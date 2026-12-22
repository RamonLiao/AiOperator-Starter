"""外部服務 tdx：伺服器共用金鑰（環境變數）與對外連線（manifest.yaml 的 network.allow）。"""
import ast
import asyncio
import json
import logging
import re
from pathlib import Path

import httpx
import pytest
from conftest import H, Endless, endless_reply

from backend import f_tdx  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
ID_VAL = "demo-client-id-1"
SECRET_VAL = "demo-client-secret-x"
TOKEN_VAL = "access-token-value-x"
UPSTREAM_TEXT = "SECRET-UPSTREAM-ORIGINAL-TEXT"
TOKEN_URL = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token"
DATA_URL = "https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/Station"


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    f_tdx._cache.clear()
    f_tdx._list_cache.clear()
    monkeypatch.setenv("TDX_CLIENT_ID", ID_VAL)
    monkeypatch.setenv("TDX_CLIENT_SECRET", SECRET_VAL)
    yield
    f_tdx._cache.clear()
    f_tdx._list_cache.clear()


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(f_tdx, "_now", c)
    return c


def station(i="0990", zh="南港", addr="台北市南港區忠孝東路七段 301 號"):
    return {"StationID": i, "StationName": {"Zh_tw": zh, "En": "Nangang"}, "StationAddress": addr}


def token_reply(token=TOKEN_VAL, expires_in=86400):
    body = {"access_token": token, "token_type": "Bearer"}
    if expires_in is not ...:
        body["expires_in"] = expires_in
    return httpx.Response(200, json=body)


def route(token=None, data=None):
    """token／data 是 handler 或固定 Response；沒給就用正常回應。"""
    token = token or (lambda r: token_reply())
    data = data or (lambda r: httpx.Response(200, json=[station()]))

    def handler(r: httpx.Request):
        h = token if str(r.url).startswith(TOKEN_URL) else data
        return h(r) if callable(h) else h

    return handler


def count(upstream, prefix):
    return sum(1 for r in upstream.requests if str(r.url).startswith(prefix))


def get(client, **kw):
    return client.get("/stations", headers=H, **kw)


def get_uncached_list(client):
    """清單快取清掉再讀：測 token 快取時，要讓每次請求都真的走到資料端點，不被清單快取擋掉。"""
    f_tdx._list_cache.clear()
    return get(client)


# ---------- 沒設定 ----------

@pytest.mark.parametrize("missing", ["TDX_CLIENT_ID", "TDX_CLIENT_SECRET"])
@pytest.mark.parametrize("how", ["unset", "empty", "blank"])
def test_missing_variable_means_not_configured_and_no_request(client, upstream, monkeypatch, missing, how):
    # 為什麼重要：沒設定是正常的示範起點，不能打到外部，也不能報錯讓廠商以為壞了
    if how == "unset":
        monkeypatch.delenv(missing)
    else:
        monkeypatch.setenv(missing, "" if how == "empty" else "  \t ")
    r = get(client)
    assert r.status_code == 200
    assert r.json() == {"configured": False, "stations": []}
    assert upstream.requests == []


def test_values_are_stripped_before_use(client, upstream, monkeypatch):
    monkeypatch.setenv("TDX_CLIENT_ID", "  " + ID_VAL + "\n")
    monkeypatch.setenv("TDX_CLIENT_SECRET", " " + SECRET_VAL + " ")
    upstream.handler = route()
    assert get(client).status_code == 200
    form = dict(httpx.QueryParams(upstream.requests[0].content.decode()))
    assert form["client_id"] == ID_VAL and form["client_secret"] == SECRET_VAL


def test_only_the_two_variables_are_read_from_environ():
    # 為什麼重要：只讀自己宣告的變數，廠商抄去也不會把整份環境（含平台注入的值）撈進來
    tree = ast.parse((ROOT / "backend" / "f_tdx.py").read_text(encoding="utf-8"))
    parents = {id(c): n for n in ast.walk(tree) for c in ast.iter_child_nodes(n)}
    uses = [n for n in ast.walk(tree) if isinstance(n, ast.Attribute) and n.attr == "environ"]
    uses += [n for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id in {"environ", "getenv"}]
    assert uses, "找不到 os.environ 的使用，守衛失效"
    seen = set()
    for n in uses:
        call = parents.get(id(parents[id(n)]))
        parent = parents[id(n)]
        ok = (
            isinstance(parent, ast.Attribute) and parent.attr == "get" and isinstance(call, ast.Call)
            and call.args and isinstance(call.args[0], ast.Constant)
            and call.args[0].value in {"TDX_CLIENT_ID", "TDX_CLIENT_SECRET"}
        )
        assert ok, "只能用 os.environ.get(\"TDX_CLIENT_ID\"／\"TDX_CLIENT_SECRET\")，行 %s" % n.lineno
        seen.add(call.args[0].value)
    assert seen == {"TDX_CLIENT_ID", "TDX_CLIENT_SECRET"}


# ---------- 正常流程 ----------

def test_lists_stations_with_documented_requests(client, upstream):
    upstream.handler = route(data=lambda r: httpx.Response(200, json=[station(), station("1000", "台北", "台北市")]))
    r = get(client)
    assert r.status_code == 200
    assert r.json() == {
        "configured": True,
        "stations": [
            {"id": "0990", "name": "南港", "address": "台北市南港區忠孝東路七段 301 號"},
            {"id": "1000", "name": "台北", "address": "台北市"},
        ],
    }
    tok, data = upstream.requests
    assert tok.method == "POST" and str(tok.url) == TOKEN_URL
    assert tok.headers["content-type"].startswith("application/" "x-www-form-urlencoded")
    assert dict(httpx.QueryParams(tok.content.decode())) == {
        "grant_type": "client_credentials", "client_id": ID_VAL, "client_secret": SECRET_VAL,
    }
    assert data.method == "GET" and str(data.url).split("?")[0] == DATA_URL
    assert data.url.params["$format"] == "JSON"
    assert data.headers["Authorization"] == "Bearer " + TOKEN_VAL


def test_caller_query_string_does_not_reach_upstream(client, upstream):
    upstream.handler = route()
    get(client, params={"$top": "1", "$filter": "x", "$format": "XML"})
    assert dict(upstream.requests[1].url.params) == {"$format": "JSON"}


# ---------- token 快取 ----------

def test_token_is_reused_until_60_seconds_before_expiry(client, upstream, clock):
    # 為什麼重要：TDX 每個 client 每分鐘只允許少數幾次換 token，每次請求都換會很快被限流
    upstream.handler = route(token=lambda r: token_reply(expires_in=3600))
    get_uncached_list(client)
    get_uncached_list(client)
    assert count(upstream, TOKEN_URL) == 1 and count(upstream, DATA_URL) == 2
    clock.t += 3600 - 61
    get_uncached_list(client)
    assert count(upstream, TOKEN_URL) == 1
    clock.t += 2  # 距到期不到 60 秒
    get_uncached_list(client)
    assert count(upstream, TOKEN_URL) == 2


@pytest.mark.parametrize("expires", [..., None, "86400", True, "abc", [], 60, 30, 0, -5, float("nan")])
def test_missing_or_bad_or_short_expires_in_is_not_cached_and_not_an_error(client, upstream, expires):
    upstream.handler = route(token=lambda r: token_reply(expires_in=expires))
    if isinstance(expires, float) and expires != expires:
        upstream.handler = route(token=httpx.Response(200, content=b'{"access_token":"t","expires_in":NaN}'))
    assert get_uncached_list(client).status_code == 200
    assert get_uncached_list(client).status_code == 200
    assert count(upstream, TOKEN_URL) == 2


def test_cache_is_not_shared_across_different_credentials(client, upstream, monkeypatch):
    # 為什麼重要：管理員換了金鑰，不能繼續拿舊金鑰換到的 token
    upstream.handler = route()
    get(client)
    monkeypatch.setenv("TDX_CLIENT_SECRET", "another-secret")
    get(client)
    assert count(upstream, TOKEN_URL) == 2


def test_concurrent_requests_exchange_token_once(upstream, monkeypatch):
    # 為什麼重要：同時開頁、連點時若每個請求都換 token，會很快撞到每分鐘的換發上限
    state = {"n": 0}

    def token(r):
        state["n"] += 1
        return token_reply()

    upstream.handler = route(token=token)
    orig = f_tdx._exchange

    async def slow(*a, **k):  # 讓換 token 要等一下，其他請求才會擠在鎖外面
        await asyncio.sleep(0.05)
        return await orig(*a, **k)

    monkeypatch.setattr(f_tdx, "_exchange", slow)

    async def burst():
        return await asyncio.gather(*[f_tdx.get_token(ID_VAL, SECRET_VAL) for _ in range(8)])

    assert set(asyncio.run(burst())) == {TOKEN_VAL}
    assert state["n"] == 1


def test_lock_works_across_different_event_loops(upstream, monkeypatch):
    # 為什麼重要：全域 asyncio.Lock 一旦在第一個事件迴圈有人排隊，換到另一個迴圈再排隊就丟 RuntimeError；
    # 測試用多個 TestClient、部署時 worker 重建迴圈都會遇到
    upstream.handler = route(token=lambda r: token_reply(expires_in=30))  # 太短不快取，每輪都要換

    orig = f_tdx._exchange

    async def slow(*a, **k):
        await asyncio.sleep(0.02)
        return await orig(*a, **k)

    monkeypatch.setattr(f_tdx, "_exchange", slow)

    async def burst():
        return await asyncio.gather(*[f_tdx.get_token(ID_VAL, SECRET_VAL) for _ in range(4)])

    assert set(asyncio.run(burst())) == {TOKEN_VAL}
    assert set(asyncio.run(burst())) == {TOKEN_VAL}


def test_failed_exchange_is_not_cached(client, upstream):
    replies = [httpx.Response(500, text=UPSTREAM_TEXT), token_reply()]
    upstream.handler = route(token=lambda r: replies.pop(0))
    assert get(client).status_code == 502
    assert get(client).status_code == 200
    assert count(upstream, TOKEN_URL) == 2


# ---------- 401：清掉重換一次 ----------

def test_data_401_clears_token_and_retries_once(client, upstream):
    tokens = iter(["old-token", "new-token"])
    seen = []

    def data(r):
        seen.append(r.headers["Authorization"])
        return httpx.Response(401) if r.headers["Authorization"].endswith("old-token") else httpx.Response(200, json=[station()])

    upstream.handler = route(token=lambda r: token_reply(next(tokens)), data=data)
    r = get(client)
    assert r.status_code == 200 and r.json()["stations"][0]["id"] == "0990"
    assert seen == ["Bearer old-token", "Bearer new-token"]
    get(client)
    assert count(upstream, TOKEN_URL) == 2  # 新 token 已快取


def test_data_401_twice_gives_502_never_401_and_stops(client, upstream):
    upstream.handler = route(data=httpx.Response(401, text=UPSTREAM_TEXT))
    r = get(client)
    assert r.status_code == 502
    assert count(upstream, DATA_URL) == 2 and count(upstream, TOKEN_URL) == 2
    assert UPSTREAM_TEXT not in r.text


def test_401_retry_keeps_a_newer_token_that_another_request_cached(upstream):
    # 為什麼重要：另一個請求剛換到新 token 時，這邊的舊 token 失效不能把新的也清掉，否則會互相踢掉
    f_tdx._cache.update(key=(ID_VAL, SECRET_VAL), token="newer", until=10**12)
    f_tdx._forget("older")
    assert f_tdx._cache.get("token") == "newer"
    f_tdx._forget("newer")
    assert "token" not in f_tdx._cache


# ---------- 金鑰不對 ----------

@pytest.mark.parametrize("reply", [
    httpx.Response(400, json={"error": "invalid_client", "error_description": UPSTREAM_TEXT}),
    httpx.Response(401, text=UPSTREAM_TEXT),
])
def test_wrong_credentials_are_told_apart_from_not_configured_and_outage(client, upstream, reply):
    # 為什麼重要：金鑰填錯要請管理員檢查兩個變數；說成服務故障會讓人白等，說成沒設定會讓人找不到問題
    upstream.handler = route(token=reply)
    r = get(client)
    assert r.status_code == 409  # 不回 401：平台約定 /v1/* 的 401 是「登入過期」
    msg = r.json()["detail"]
    assert "TDX_CLIENT_ID" in msg and "TDX_CLIENT_SECRET" in msg and "不正確" in msg
    assert "暫時" not in msg and "故障" not in msg
    assert UPSTREAM_TEXT not in r.text and SECRET_VAL not in r.text
    assert count(upstream, DATA_URL) == 0
    assert f_tdx._cache == {}


def test_other_400_from_token_endpoint_is_not_blamed_on_credentials(client, upstream):
    upstream.handler = route(token=httpx.Response(400, json={"error": "invalid_request"}))
    r = get(client)
    assert r.status_code == 502 and "不正確" not in r.json()["detail"]


# ---------- 其他錯誤的中文說明 ----------

@pytest.mark.parametrize("where", ["token", "data"])
def test_429_timeout_bad_json_have_chinese_messages(client, upstream, where):
    def put(h):
        upstream.handler = route(**{where: h})

    put(httpx.Response(429, text=UPSTREAM_TEXT))
    r = get(client)
    assert r.status_code == 429 and "次數" in r.json()["detail"]

    def boom(request):
        raise httpx.ReadTimeout("slow " + SECRET_VAL, request=request)

    put(boom)
    f_tdx._cache.clear()
    r = get(client)
    assert r.status_code == 504 and "逾時" in r.json()["detail"]

    put(httpx.Response(200, content=b"<html>" + UPSTREAM_TEXT.encode()))
    f_tdx._cache.clear()
    r = get(client)
    assert r.status_code == 502 and "無法讀取" in r.json()["detail"]
    assert UPSTREAM_TEXT not in r.text and SECRET_VAL not in r.text


@pytest.mark.parametrize("where", ["token", "data"])
def test_5xx_and_connect_error_map_to_502(client, upstream, where):
    upstream.handler = route(**{where: httpx.Response(503, text=UPSTREAM_TEXT)})
    r = get(client)
    assert r.status_code == 502 and UPSTREAM_TEXT not in r.text

    def refuse(request):
        raise httpx.ConnectError("refused " + SECRET_VAL, request=request)

    upstream.handler = route(**{where: refuse})
    f_tdx._cache.clear()
    r = get(client)
    assert r.status_code == 502 and SECRET_VAL not in r.text


@pytest.mark.parametrize("bad", [
    {"token_type": "Bearer"}, {"access_token": ""}, {"access_token": 123}, {"access_token": "a b"},
    {"access_token": "x" * 5000}, [],
])
def test_token_reply_without_usable_access_token_is_502(client, upstream, bad):
    upstream.handler = route(token=httpx.Response(200, json=bad))
    r = get(client)
    assert r.status_code == 502
    assert count(upstream, DATA_URL) == 0 and f_tdx._cache == {}


def test_redirect_is_not_followed(client, upstream):
    # 為什麼重要：token 在標頭裡，被轉址到別的主機就外洩了
    def data(r):
        return httpx.Response(302, headers={"Location": "https://evil.example/steal"})

    upstream.handler = route(data=data)
    r = get(client)
    assert r.status_code == 502
    assert all(u.startswith("https://tdx.transportdata.tw/") for u in (str(x.url) for x in upstream.requests))


@pytest.fixture
def client_kwargs(upstream, monkeypatch):
    seen: list = []
    base = httpx.AsyncClient

    class Recording(base):
        def __init__(self, *args, **kwargs):
            seen.append(kwargs)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", Recording)
    return seen


def test_http_client_uses_defaults_for_proxy_and_has_timeouts_below_60s(client, upstream, client_kwargs):
    # 為什麼重要：平台靠 HTTP_PROXY／HTTPS_PROXY 放行對外連線，關掉 trust_env 或自訂 proxy 在容器裡就連不出去
    upstream.handler = route()
    get(client)
    assert client_kwargs
    for kw in client_kwargs:
        assert kw.get("trust_env", True) is True
        assert not ({"proxy", "proxies", "mounts", "verify"} & set(kw))
        assert kw.get("follow_redirects", False) is False
        t = kw["timeout"]
        assert isinstance(t, httpx.Timeout)
        assert all(v is not None and v < 60 for v in (t.connect, t.read, t.write, t.pool))
    assert f_tdx.TOTAL_TIMEOUT < 60


def test_total_time_limit_applies_across_token_and_data(client, upstream, monkeypatch):
    # 為什麼重要：平台一般請求 60 秒就斷；後端要先回帶說明的逾時，而不是讓使用者看到空白斷線
    monkeypatch.setattr(f_tdx, "TOTAL_TIMEOUT", 0.05)

    async def never(*a, **k):
        await asyncio.sleep(5)

    monkeypatch.setattr(f_tdx, "_exchange", never)
    r = get(client)
    assert r.status_code == 504 and "逾時" in r.json()["detail"]


def test_oversized_reply_is_502(client, upstream):
    upstream.handler = route(data=httpx.Response(200, content=b"[" + b"0," * 1_500_000 + b"0]"))
    r = get(client)
    assert r.status_code == 502


# ---------- 回應驗證 ----------

def test_non_array_reply_is_502(client, upstream):
    for body in ({"value": []}, "text", None, 5):
        f_tdx._cache.clear()
        upstream.handler = route(data=httpx.Response(200, json=body))
        r = get(client)
        assert r.status_code == 502, body


def test_bad_items_are_skipped_good_ones_kept(client, upstream):
    items = [
        station("A1", "好站"), "junk", None, 7, [],
        {"StationName": {"Zh_tw": "沒有 id"}},
        {"StationID": "", "StationName": {"Zh_tw": "空 id"}},
        {"StationID": 5, "StationName": {"Zh_tw": "數字 id"}},
        {"StationID": "B1"}, {"StationID": "B2", "StationName": "字串"}, {"StationID": "B3", "StationName": {"Zh_tw": ""}},
        {"StationID": "B4", "StationName": {"Zh_tw": 9}},
        {"StationID": "x" * 200, "StationName": {"Zh_tw": "id 太長"}},
        {"StationID": "C1", "StationName": {"Zh_tw": "沒地址"}},
        {"StationID": "C2", "StationName": {"Zh_tw": "地址不是字串"}, "StationAddress": {"a": 1}},
    ]
    upstream.handler = route(data=httpx.Response(200, json=items))
    got = get(client).json()["stations"]
    assert [s["id"] for s in got] == ["A1", "C1", "C2"]
    assert got[1]["address"] == "" and got[2]["address"] == ""
    assert all(set(s) == {"id", "name", "address"} for s in got)


def test_text_is_capped_and_count_is_capped(client, upstream):
    big = [station(str(i), "名" * 100, "址" * 400) for i in range(300)]
    upstream.handler = route(data=httpx.Response(200, json=big))
    got = get(client).json()["stations"]
    assert 0 < len(got) <= f_tdx.MAX_STATIONS
    assert all(len(s["name"]) <= f_tdx.NAME_LIMIT and len(s["address"]) <= f_tdx.ADDRESS_LIMIT for s in got)


def test_control_characters_are_removed_from_text(client, upstream):
    upstream.handler = route(data=httpx.Response(200, json=[station("A1", "南\x00港‮", "台北\r\n市​")]))
    s = get(client).json()["stations"][0]
    assert s["name"] == "南港" and "\n" not in s["address"] and "​" not in s["address"]


# ---------- 機密不外流 ----------

def test_secret_and_token_never_in_response_or_log(client, upstream, caplog):
    caplog.set_level(logging.DEBUG)
    upstream.handler = route(data=lambda r: httpx.Response(200, json=[station()]))
    ok = get(client)
    upstream.handler = route(token=httpx.Response(400, json={"error": "invalid_client"}))
    f_tdx._cache.clear()
    bad = get(client)
    upstream.handler = route(data=httpx.Response(500, text=SECRET_VAL + TOKEN_VAL))
    f_tdx._cache.clear()
    down = get(client)
    for text in (ok.text, bad.text, down.text, caplog.text):
        assert SECRET_VAL not in text and TOKEN_VAL not in text and ID_VAL not in text
    assert caplog.text, "沒有任何 log，守衛失效"


def test_not_configured_response_has_no_values(client, upstream, monkeypatch):
    monkeypatch.delenv("TDX_CLIENT_SECRET")
    r = get(client)
    assert ID_VAL not in r.text and SECRET_VAL not in r.text


# ---------- manifest.yaml／env.example ----------

def _manifest_allow() -> list[str]:
    allow, mode = [], None
    for line in (ROOT / "manifest.yaml").read_text(encoding="utf-8").splitlines():
        if re.match(r"^network:\s*$", line):
            mode = "network"
        elif mode == "network" and re.match(r"^  allow:\s*$", line):
            mode = "allow"
        elif mode == "allow" and (m := re.match(r"^    - (\S+)\s*$", line)):
            allow.append(m.group(1))
        elif line and not line.startswith(" "):
            mode = None
    return allow


def test_manifest_network_allow_is_exactly_tdx():
    # 為什麼重要：對外連線只放行宣告的網域；多列一個就多一個可外送資料的出口，漏列則容器連不出去
    assert _manifest_allow() == ["tdx.transportdata.tw"]


def test_env_example_declares_two_optional_variables():
    # 為什麼重要：說明含「選填」才是選填；少了它，沒設金鑰的人會被平台擋在上架前
    lines = (ROOT / "env.example").read_text(encoding="utf-8").splitlines()
    names = [l.split("=")[0] for l in lines if re.match(r"^[A-Z][A-Z0-9_]*=", l)]
    assert names == ["TDX_CLIENT_ID", "TDX_CLIENT_SECRET"]
    for i, l in enumerate(lines):
        if re.match(r"^TDX_[A-Z_]+=", l):
            assert l.endswith("="), "env.example 不放值"
            assert lines[i - 1].startswith("#") and "選填" in lines[i - 1]


def test_ops_yaml_declares_stations_read():
    ops = (ROOT / "ops.yaml").read_text(encoding="utf-8")
    assert re.search(r"path: /stations, kind: read \}", ops)
    assert "conn:" not in re.search(r"^.*path: /stations.*$", ops, re.M).group(0)


def test_endless_station_reply_is_aborted_early_with_too_large(client, upstream):
    # 為什麼重要：先整份讀完才檢查大小，上限就沒有保護記憶體的效果；要邊讀邊數、超過就中止
    stream = Endless()

    def handler(r):
        if r.url.path.endswith("/token"):
            return httpx.Response(200, json={"access_token": TOKEN_VAL, "expires_in": 3600})
        return endless_reply(stream)

    upstream.handler = handler
    r = client.get("/stations", headers=H)
    assert r.status_code == 502 and "太大" in r.json()["detail"]
    assert stream.sent <= f_tdx.MAX_BODY // stream.chunk + 2 and stream.closed


def test_endless_token_reply_is_aborted_early_too(client, upstream):
    stream = Endless()
    upstream.handler = lambda r: endless_reply(stream)
    r = client.get("/stations", headers=H)
    assert r.status_code == 502 and "太大" in r.json()["detail"]
    assert stream.sent <= f_tdx.MAX_BODY // stream.chunk + 2


# ---------- 車站清單快取（公開資料，全體共用） ----------

def test_refresh_within_a_few_minutes_does_not_call_tdx_again(client, upstream, clock):
    # 為什麼重要：TDX 的額度是所有公司、所有員工共用的；任一人連按「重新整理」不能把額度用光
    upstream.handler = route()
    first = get(client)
    clock.t += f_tdx.STATIONS_TTL - 1
    second = get(client)
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    assert count(upstream, DATA_URL) == 1 and count(upstream, TOKEN_URL) == 1


def test_list_is_read_again_after_it_expires(client, upstream, clock):
    names = iter(["南港", "台北"])
    upstream.handler = route(data=lambda r: httpx.Response(200, json=[station(zh=next(names))]))
    assert get(client).json()["stations"][0]["name"] == "南港"
    clock.t += f_tdx.STATIONS_TTL + 1
    assert get(client).json()["stations"][0]["name"] == "台北"
    assert count(upstream, DATA_URL) == 2


def test_list_cache_lasts_minutes_not_hours():
    assert 60 <= f_tdx.STATIONS_TTL <= 600


def test_failed_list_read_is_not_cached(client, upstream):
    # 為什麼重要：一次失敗若被記住，使用者會在好幾分鐘內一直看到錯誤
    replies = [httpx.Response(500, text=UPSTREAM_TEXT), httpx.Response(200, json=[station()])]
    upstream.handler = route(data=lambda r: replies.pop(0))
    assert get(client).status_code == 502
    assert get(client).status_code == 200
    assert count(upstream, DATA_URL) == 2


def test_concurrent_list_requests_hit_tdx_once(upstream, monkeypatch):
    # 為什麼重要：同時開頁、連點時，每個請求各打一次 TDX 會很快撞到共用額度
    upstream.handler = route()
    orig = f_tdx._read_stations

    async def slow(token):
        await asyncio.sleep(0.05)
        return await orig(token)

    monkeypatch.setattr(f_tdx, "_read_stations", slow)

    async def burst():
        return await asyncio.gather(*[f_tdx._station_list(ID_VAL, SECRET_VAL) for _ in range(8)])

    results = asyncio.run(burst())
    assert all(r == results[0] for r in results)
    assert count(upstream, DATA_URL) == 1


def test_changed_credentials_do_not_reuse_cached_list_or_token(client, upstream, monkeypatch):
    # 為什麼重要：管理員換了金鑰，舊金鑰換到的 token 與用它讀到的清單都不能沿用（新金鑰若填錯，要馬上看到錯誤）
    upstream.handler = route()
    get(client)
    monkeypatch.setenv("TDX_CLIENT_SECRET", "another-secret")
    upstream.handler = route(token=httpx.Response(401, text=UPSTREAM_TEXT))
    r = get(client)
    assert r.status_code == 409
    assert count(upstream, TOKEN_URL) == 2


def test_cached_list_is_the_public_data_only_and_source_says_so():
    # 為什麼重要：只有與使用者無關的公開資料才能全體共用；這份示範會被照抄，註解要把這條界線寫清楚
    text = (ROOT / "backend" / "f_tdx.py").read_text(encoding="utf-8")
    assert "公開資料" in text and "個人資料" in text
