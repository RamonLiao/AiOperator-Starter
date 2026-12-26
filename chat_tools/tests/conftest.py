"""測試設定：假的平台（llm 與 KV 回呼），不打真的網路、不花點數。"""
import json
import re
import sys
import warnings
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

# 新版 starlette 的 TestClient 對 httpx 發出棄用提示；範例沿用 httpx，只濾掉這一則
warnings.filterwarnings("ignore", message=r"Using .httpx. with .starlette\.testclient.")
from fastapi.testclient import TestClient  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.router import router  # noqa: E402

H = {"X-Aip-Mid": "1001", "X-Aip-Staffid": "7", "X-Aip-Request-Id": "r1", "X-Aip-Callback-Token": "tok-1"}


def call(name: str, arguments="{}", call_id="call_1") -> dict:
    return {"type": "function_call", "id": "fc_" + call_id, "call_id": call_id, "name": name,
            "arguments": arguments if isinstance(arguments, str) else json.dumps(arguments, ensure_ascii=False)}


def say(text: str) -> dict:
    return {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}]}


class Platform:
    def __init__(self):
        self.turns: list = []                  # 每次 llm 呼叫依序拿一個：output 清單，或 (status, error)
        self.llm_bodies: list[dict] = []
        self.kv: dict[str, dict] = {}
        self.put_errors: list = []             # 每次 PUT 依序拿一個：None＝照常；(status, error)＝回這個錯
        self.paths: list[str] = []
        # 假的平台工具：清單、確認單（waiting → approved／declined）、實際執行過的呼叫
        self.tools: list[dict] = []
        self.tickets: dict[str, dict] = {}
        self.ran: list = []
        self.tool_bodies: list[bytes] = []
        self.tool_replies: list = []           # 指定下幾次 /v1/tools/call 的回應：(status, json) 或 httpx 例外
        self.results: dict[str, dict] = {}     # 指定某工具的執行結果
        self.files: dict = {}              # file_id → bytes，或 (標頭, httpx.AsyncByteStream)
        self.list_reply = None             # 指定 /v1/tools 的回應：(status, json) 或 httpx 例外

    def decide(self, confirm_id: str, approve: bool) -> None:
        """使用者在平台外框按了確認或取消。"""
        self.tickets[confirm_id]["state"] = "approved" if approve else "declined"

    def _run(self, name: str) -> dict:
        self.ran.append(name)
        return self.results.get(name, {"ok": True, "data": {"tool": name}})

    def _tool_call(self, request: httpx.Request) -> httpx.Response:
        self.tool_bodies.append(request.read())
        if self.tool_replies:
            reply = self.tool_replies.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return httpx.Response(reply[0], json=reply[1])
        content = request.content
        if request.headers["content-type"].startswith("multipart/"):
            fields = dict(re.findall(rb'name="(name|confirm_id)"\r\n\r\n([^\r]*)', content))
            body = {k.decode(): v.decode() for k, v in fields.items()}
        else:
            body = json.loads(content)
        if "confirm_id" in body:
            t = self.tickets.get(body["confirm_id"])
            if t is None:
                return httpx.Response(410, json={"error": "confirm_expired", "message": "確認單過期或不存在，請重新操作"})
            if t["state"] == "waiting":
                return httpx.Response(409, json={"error": "not_confirmed", "message": "使用者還沒確認"})
            if t["state"] == "declined":
                return httpx.Response(409, json={"error": "declined", "message": "使用者取消了，沒有執行"})
            if t["result"] is None:
                t["result"] = self._run(t["name"])
            return httpx.Response(200, json=t["result"])
        tool = next(t for t in self.tools if t["name"] == body["name"])
        if not tool["confirm"]:
            return httpx.Response(200, json=self._run(body["name"]))
        confirm_id = f"cid-{len(self.tickets) + 1:028d}"
        self.tickets[confirm_id] = {"name": body["name"], "state": "waiting", "result": None}
        return httpx.Response(200, json={"ok": False, "confirm_required": True, "confirm_id": confirm_id, "expires_in": 600})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.paths.append(path)
        assert request.headers["X-Aip-Callback-Token"] == "tok-1"
        if path == "/v1/tools":
            if isinstance(self.list_reply, Exception):
                raise self.list_reply
            if self.list_reply:
                return httpx.Response(self.list_reply[0], json=self.list_reply[1])
            return httpx.Response(200, json={"tools": self.tools})
        if path == "/v1/tools/call":
            return self._tool_call(request)
        if path == "/files/content":
            data = self.files.get(request.url.params["file_id"])
            if data is None:
                return httpx.Response(404, json={"error": "not_found"})
            if isinstance(data, tuple):
                return httpx.Response(200, headers={"content-type": "image/jpeg", **data[0]}, stream=data[1])
            return httpx.Response(200, content=data, headers={"content-type": "image/jpeg"})
        if path == "/v1/capabilities/llm":
            self.llm_bodies.append(json.loads(request.content))
            turn = self.turns.pop(0)
            if isinstance(turn, tuple):
                return httpx.Response(turn[0], json={"error": turn[1]})
            text = "".join(p["text"] for i in turn if i["type"] == "message" for p in i["content"])
            return httpx.Response(200, json={"output_text": text, "output": turn, "status": "completed"})
        if path == "/kv":
            return httpx.Response(200, json={"keys": sorted(self.kv)})
        key = path.removeprefix("/kv/")
        if request.method == "PUT":
            failure = self.put_errors.pop(0) if self.put_errors else None
            if failure:
                return httpx.Response(failure[0], json={"error": failure[1]})
            if key in self.kv:
                return httpx.Response(409, json={"error": "version_conflict"})
            self.kv[key] = json.loads(request.content)
            return httpx.Response(204)
        return httpx.Response(200, json=self.kv[key]) if key in self.kv else httpx.Response(404, json={"error": "not_found"})


@pytest.fixture
def platform(monkeypatch):
    fake = Platform()
    real = httpx.AsyncClient

    class MockedClient(real):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(fake)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", MockedClient)
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://platform.test")
    return fake


SCHEMAS = Path(__file__).resolve().parent.parent / "schemas"


def check_schema(name: str, body) -> None:
    """schemas/ 是上傳必要檔、給人照著寫的：要跟實際收送的欄位一致。沒裝 jsonschema 的環境不檢查。"""
    try:
        import jsonschema
    except ImportError:
        return
    jsonschema.validate(body, json.loads((SCHEMAS / f"{name}.json").read_text(encoding="utf-8")))


class CheckedClient(TestClient):
    """每一次成功的 POST /chat 都拿實際的請求與回應對 schema。"""

    def post(self, url, *args, **kwargs):
        response = super().post(url, *args, **kwargs)
        if url == "/chat" and response.status_code == 200:
            check_schema("request", json.loads(response.request.content))
            check_schema("response", response.json())
        return response


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(router)
    return CheckedClient(app)
