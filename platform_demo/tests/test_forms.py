import asyncio
import json
import logging

import httpx
import pytest
from conftest import H

from backend import f_forms

TOKEN = "ya.SECRET-TOKEN-VALUE-A"
GH = {**H, "X-Aip-Conn-Google": TOKEN}
GOOGLE_BODY = '{"error":{"message":"SECRET-GOOGLE-TEXT","errors":[{"reason":"SECRET-REASON"}]}}'
FORMS = "https://forms.googleapis.com/v1/forms"
FID = "1FAIpQLSd-abc_XYZ0123456789"
EDIT = f"https://docs.google.com/forms/d/{FID}/edit"
RESPONDER = f"https://docs.google.com/forms/d/e/{FID}/viewform"
QUESTIONS = [
    {"title": "你的姓名", "type": "short"},
    {"title": "喜歡的顏色", "type": "choice", "options": ["紅", "藍", "綠"]},
]


class FakeForms:
    """假的 Google 表單：依網址分三步；fail[步驟] 可設成回應、例外或 async 函式。"""

    def __init__(self):
        self.fail: dict = {}
        self.create_reply = {"formId": FID, "responderUri": RESPONDER}

    def __call__(self, request: httpx.Request):
        url = str(request.url)
        step = "publish" if url.endswith(":setPublishSettings") else "items" if url.endswith(":batchUpdate") else "create"
        f = self.fail.get(step)
        if isinstance(f, Exception):
            raise f
        if f is not None:
            return f(request) if callable(f) else httpx.Response(f, text=GOOGLE_BODY)
        return httpx.Response(200, json=self.create_reply if step == "create" else {})


@pytest.fixture
def gf(upstream):
    upstream.handler = FakeForms()
    return upstream.handler


def make(client, headers=GH, **over):
    body = {"title": "活動報名表", "questions": QUESTIONS}
    body.update(over)
    return client.post("/forms", json=body, headers=headers)


def has_chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


# ---- 成功 ----

def test_create_runs_three_steps_once_each_in_order(client, upstream, gf):
    # 為什麼重要：API 建立時只收標題，題目與發布要另外兩步；少一步表單就是空的或沒人填得了
    r = make(client)
    assert r.status_code == 200
    assert r.json() == {"edit_url": EDIT, "responder_url": RESPONDER, "published": True}
    a, b, c = upstream.requests
    assert [x.method for x in upstream.requests] == ["POST"] * 3
    assert str(a.url) == FORMS and str(b.url) == f"{FORMS}/{FID}:batchUpdate" and str(c.url) == f"{FORMS}/{FID}:setPublishSettings"
    assert all(x.headers["Authorization"] == "Bearer " + TOKEN for x in upstream.requests)
    assert json.loads(a.content) == {"info": {"title": "活動報名表", "documentTitle": "活動報名表"}}
    reqs = json.loads(b.content)["requests"]
    assert reqs[0] == {"createItem": {"item": {"title": "你的姓名", "questionItem": {"question": {"required": False, "textQuestion": {"paragraph": False}}}}, "location": {"index": 0}}}
    q2 = reqs[1]["createItem"]
    assert q2["location"] == {"index": 1}
    assert q2["item"]["questionItem"]["question"]["choiceQuestion"] == {"type": "RADIO", "options": [{"value": "紅"}, {"value": "藍"}, {"value": "綠"}]}
    assert json.loads(c.content) == {"publishSettings": {"publishState": {"isPublished": True, "isAcceptingResponses": True}}, "updateMask": "publishState"}


def test_edit_url_is_built_from_fixed_prefix_and_validated_id(client, upstream, gf):
    # 為什麼重要：網址不能直接採用 Google 回的字串，id 先驗過字元才組
    gf.create_reply = {"formId": "a-b_C9", "responderUri": RESPONDER}
    assert make(client).json()["edit_url"] == "https://docs.google.com/forms/d/a-b_C9/edit"


@pytest.mark.parametrize("uri", [None, 5, "", "http://docs.google.com/forms/d/e/x/viewform", "https://evil.example/forms/x",
                                 "https://docs.google.com.evil.example/forms/x", "https://docs.google.com/forms", "javascript:alert(1)",
                                 "https://docs.google.com/forms/x y", "https://docs.google.com/forms/x\n"])
def test_responder_url_must_have_google_forms_prefix_else_fallback(client, upstream, gf, uri):
    # 為什麼重要：填答網址會給使用者複製貼上；不是 Google 表單網址的一律不轉出，改用自己組的
    gf.create_reply = {"formId": FID, "responderUri": uri}
    assert make(client).json()["responder_url"] == f"https://docs.google.com/forms/d/{FID}/viewform"


@pytest.mark.parametrize("over", [
    {"title": ""}, {"title": "   "}, {"title": None}, {"title": 5}, {"title": "a\nb"}, {"title": "x" * 201},
    {"questions": []}, {"questions": None}, {"questions": "x"}, {"questions": [{"title": "q", "type": "short"}] * 11},
    {"questions": ["x"]}, {"questions": [{"title": "", "type": "short"}]}, {"questions": [{"title": "q", "type": "date"}]},
    {"questions": [{"title": "q", "type": "short", "options": ["a", "b"]}]},
    {"questions": [{"title": "q", "type": "choice"}]}, {"questions": [{"title": "q", "type": "choice", "options": ["a"]}]},
    {"questions": [{"title": "q", "type": "choice", "options": ["a"] * 2}]},
    {"questions": [{"title": "q", "type": "choice", "options": [str(i) for i in range(11)]}]},
    {"questions": [{"title": "q", "type": "choice", "options": ["a", ""]}]},
    {"questions": [{"title": "q", "type": "choice", "options": ["a", "b\n"]}]},
    {"questions": [{"title": "q", "type": "short", "required": True}]},
    {"extra": 1}, {"description": "x"},
])
def test_create_bad_input_is_400_without_any_request(client, upstream, gf, over):
    r = make(client, **over)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_create_accepts_boundaries(client, upstream, gf):
    qs = [{"title": "字" * 200, "type": "choice", "options": ["選" * 100, "x"]}] + [{"title": "q", "type": "short"}] * 9
    assert make(client, title="字" * 200, questions=qs).status_code == 200
    assert make(client, questions=[{"title": "q", "type": "choice", "options": [str(i) for i in range(10)]}]).status_code == 200


@pytest.mark.parametrize("body", [[], "x", None])
def test_non_object_body_is_400(client, upstream, gf, body):
    assert client.post("/forms", json=body, headers=GH).status_code == 400
    assert client.post("/forms", content=b"not json", headers=GH).status_code == 400
    assert upstream.requests == []


def test_missing_token_is_409_before_validation(client, upstream, gf):
    r = make(client, headers=H, title="")
    assert r.status_code == 409 and r.json()["detail"] == "請先連結 Google"
    assert upstream.requests == []


# ---- 第一步失敗：表單沒建出來，或不確定 ----

@pytest.mark.parametrize("google,status", [(400, 400), (401, 409), (403, 403), (429, 429)])
def test_create_step_definite_rejection_says_nothing_was_created(client, upstream, gf, google, status):
    gf.fail["create"] = google
    r = make(client)
    assert r.status_code == status and isinstance(r.json()["detail"], str)
    assert "可能已建立" not in r.json()["detail"] and "SECRET" not in r.text
    assert len(upstream.requests) == 1


@pytest.mark.parametrize("fail,status", [(httpx.ReadTimeout("t"), 504), (httpx.ReadError("x"), 502), (503, 502), (200, 502)])
def test_create_step_uncertain_says_maybe_created_and_stops(client, upstream, gf, fail, status):
    # 為什麼重要：建立沒有去重，逾時或 5xx 時表單可能已在雲端硬碟；訊息要叫使用者先確認，不能自動重送
    gf.fail["create"] = fail if isinstance(fail, Exception) else (lambda r: httpx.Response(fail, text="<html>x</html>")) if fail == 200 else fail
    r = make(client)
    assert r.status_code == status and "可能已建立" in r.json()["detail"] and "雲端硬碟" in r.json()["detail"]
    assert len(upstream.requests) == 1


def test_connect_failure_on_create_does_not_claim_maybe_created(client, upstream, gf):
    gf.fail["create"] = httpx.ConnectError("x")
    r = make(client)
    assert r.status_code == 502 and "可能已建立" not in r.json()["detail"]


@pytest.mark.parametrize("reply", [{}, {"formId": ""}, {"formId": 5}, {"formId": "a/b"}, {"formId": "a b"}, {"formId": "../x"}, {"formId": "a" * 201}])
def test_create_reply_with_unusable_form_id_stops_and_says_maybe_created(client, upstream, gf, reply):
    # 為什麼重要：id 會放進後續網址，只收預期字元；拿不到可用的 id 就不能繼續呼叫，也不能給編輯網址
    gf.create_reply = reply
    r = make(client)
    assert r.status_code == 502 and "可能已建立" in r.json()["detail"]
    assert len(upstream.requests) == 1


# ---- 第二、三步失敗：表單一定已存在 ----

def partial(r):
    d = r.json()["detail"]
    assert isinstance(d, dict) and d["reason"] == "partial"
    return d


@pytest.mark.parametrize("google", [400, 403, 429])
def test_items_step_rejection_reports_created_without_questions_and_edit_url(client, upstream, gf, google):
    gf.fail["items"] = google
    r = make(client)
    d = partial(r)
    assert r.status_code == 502 and d["stage"] == "items" and d["edit_url"] == EDIT
    assert "表單已建立" in d["message"] and "題目沒有加完" in d["message"] and "不要重按建立" in d["message"]
    assert "SECRET" not in r.text and len(upstream.requests) == 2  # 沒有發布步驟


@pytest.mark.parametrize("google", [400, 401, 403, 429])
def test_publish_failure_after_create_reports_created_not_published_with_edit_url(client, upstream, gf, google):
    # 為什麼重要：建立成功但發布失敗時，表單已經在使用者的雲端硬碟；不能回成功也不能叫人重按建立
    gf.fail["publish"] = google
    r = make(client)
    d = partial(r)
    assert r.status_code == 502 and d["stage"] == "publish" and d["edit_url"] == EDIT and d["published"] is False
    assert "表單已建立" in d["message"] and "尚未發布" in d["message"] and "可能尚未發布" not in d["message"]
    assert "不要重按建立" in d["message"] and "SECRET" not in r.text
    assert len(upstream.requests) == 3


@pytest.mark.parametrize("fail", [httpx.ReadTimeout("t"), httpx.ReadError("x"), 503])
def test_publish_uncertain_failure_says_maybe_not_published(client, upstream, gf, fail):
    gf.fail["publish"] = fail
    d = partial(make(client))
    assert "可能尚未發布" in d["message"] and d["edit_url"] == EDIT


def test_items_uncertain_failure_says_maybe_incomplete(client, upstream, gf):
    gf.fail["items"] = httpx.ReadTimeout("t")
    d = partial(make(client))
    assert "可能沒有加完" in d["message"] and d["stage"] == "items"


def test_partial_replies_are_never_504_because_the_page_drops_504_bodies(client, upstream, gf):
    # 為什麼重要：前端共用層對 504 一律不讀內容；用 504 回報「已建立」，編輯網址就會在路上消失
    gf.fail["publish"] = httpx.ReadTimeout("t")
    assert make(client).status_code == 502


def test_every_step_is_sent_at_most_once(client, upstream, gf):
    # 為什麼重要：建立與發布都沒有去重；任何自動重試都可能多出一份表單
    gf.fail["items"] = 503
    make(client)
    assert [str(r.url) for r in upstream.requests].count(FORMS) == 1 and len(upstream.requests) == 2


# ---- 總時限 ----

def test_total_time_limit_is_below_the_platform_60_seconds():
    assert 0 < f_forms.TOTAL_TIMEOUT <= 45


def test_total_limit_during_create_says_maybe_created(client, upstream, gf, monkeypatch):
    monkeypatch.setattr(f_forms, "TOTAL_TIMEOUT", 0.05)

    async def slow(r):
        await asyncio.sleep(5)
        return httpx.Response(200, json={"formId": FID})

    gf.fail["create"] = slow
    r = make(client)
    assert r.status_code == 504 and "可能已建立" in r.json()["detail"]


@pytest.mark.parametrize("step,stage", [("items", "items"), ("publish", "publish")])
def test_total_limit_after_create_reports_created_with_edit_url(client, upstream, gf, monkeypatch, step, stage):
    # 為什麼重要：三步加起來可能超過平台 60 秒；後端要先在自己的總時限回「已建立」與編輯網址
    monkeypatch.setattr(f_forms, "TOTAL_TIMEOUT", 0.2)

    async def slow(r):
        await asyncio.sleep(5)
        return httpx.Response(200, json={})

    gf.fail[step] = slow
    r = make(client)
    d = partial(r)
    assert r.status_code == 502 and d["stage"] == stage and d["edit_url"] == EDIT
    assert ("可能沒有加完" if stage == "items" else "可能尚未發布") in d["message"]


# ---- 不外洩 ----

def test_token_titles_and_google_text_never_in_responses_or_logs(client, upstream, gf, caplog):
    caplog.set_level(logging.DEBUG)
    qs = [{"title": "機密題目", "type": "choice", "options": ["機密選項甲", "機密選項乙"]}]
    results = [make(client, title="機密標題", questions=qs)]
    for step in ("create", "items", "publish"):
        for fail in (400, 403, 500, httpx.ReadError("失敗 機密標題")):
            gf.fail = {step: fail}
            results.append(make(client, title="機密標題", questions=qs))
    for r in results:
        for secret in (TOKEN, "SECRET", "機密標題", "機密題目", "機密選項"):
            assert secret not in r.text
    for secret in (TOKEN, "Bearer", "SECRET", "機密標題", "機密題目", "機密選項"):
        assert secret not in caplog.text, secret
    assert caplog.text
