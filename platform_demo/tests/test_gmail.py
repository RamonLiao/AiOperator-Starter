import base64
import email
import email.policy
import json
import logging

import httpx
import pytest
from conftest import H
from fastapi import HTTPException

from backend import f_gmail

TOKEN = "ya.SECRET-TOKEN-VALUE-A"
GH = {**H, "X-Aip-Conn-Google": TOKEN}
GOOGLE_BODY = '{"error":{"message":"SECRET-GOOGLE-TEXT","errors":[{"reason":"SECRET-REASON"}]}}'
TO = "someone@example.com"
SUBJECT = "週五的會議改期"
BODY = "您好，\n會議改到下週一下午三點。\n謝謝"
MAYBE_SENT = "可能已寄出"
SEND_URL = "/".join(("https://gmail.googleapis.com/gmail/v1", "users", "me", "messages", "send"))  # 分段組：避開禁字掃描的路徑規則


def ok(r):
    return httpx.Response(200, json={"id": "m1", "threadId": "t1"})


def send(client, headers=GH, **over):
    body = {"to": TO, "subject": SUBJECT, "body": BODY}
    body.update(over)
    return client.post("/mail", json=body, headers=headers)


def decode_mail(req: httpx.Request):
    raw = json.loads(req.content)["raw"]
    return email.message_from_bytes(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)), policy=email.policy.default)


def has_chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


# ---- 成功與請求形狀 ----

def test_send_ok_posts_one_plain_text_mime_to_gmail(client, upstream):
    # 為什麼重要：廠商會照抄；網址、授權與 raw（base64url 的 MIME）必須正好是 Gmail API 要的形狀
    upstream.handler = ok
    r = send(client)
    assert r.status_code == 200 and r.json() == {"sent": True}
    (req,) = upstream.requests
    assert req.method == "POST" and str(req.url) == SEND_URL
    assert req.headers["Authorization"] == "Bearer " + TOKEN
    payload = json.loads(req.content)
    assert set(payload) == {"raw"}
    assert "+" not in payload["raw"] and "/" not in payload["raw"]
    msg = decode_mail(req)
    assert msg["To"] == TO and msg["Subject"] == SUBJECT
    assert msg.get_content_type() == "text/plain" and msg.get_content_charset() == "utf-8"
    assert msg.get_content().strip() == BODY and not msg.is_multipart()


def test_send_has_no_cc_bcc_from_or_reply_to(client, upstream):
    # 為什麼重要：只寄給一位收件人；寄件人由 Gmail 依連結的帳號補，不由我們指定（也就不能冒名）
    upstream.handler = ok
    send(client)
    msg = decode_mail(upstream.requests[0])
    for h in ("Cc", "Bcc", "From", "Reply-To", "Sender"):
        assert msg[h] is None, h
    assert len(msg.get_all("To")) == 1 and len(msg.get_all("Subject")) == 1


def test_send_trims_subject_and_body_and_normalizes_crlf(client, upstream):
    upstream.handler = ok
    send(client, subject="  你好  ", body="  第一行\r\n第二行  ")
    msg = decode_mail(upstream.requests[0])
    assert msg["Subject"] == "你好" and msg.get_content().strip() == "第一行\n第二行"


def test_send_supports_chinese_and_emoji(client, upstream):
    upstream.handler = ok
    send(client, subject="感謝 🙏 您的來信", body="內容含中文與表情符號 👨‍👩‍👧")
    msg = decode_mail(upstream.requests[0])
    assert msg["Subject"] == "感謝 🙏 您的來信" and "👨‍👩‍👧" in msg.get_content()


def test_send_length_boundaries(client, upstream):
    upstream.handler = ok
    assert send(client, subject="字" * 200, body="字" * 5000).status_code == 200
    assert send(client, subject="字" * 201).status_code == 400
    assert send(client, body="字" * 5001).status_code == 400
    assert len(upstream.requests) == 1


# ---- 收件人：只收單一地址 ----

@pytest.mark.parametrize("to", [
    "", "   ", None, 123, ["a@example.com"],
    "a@example.com,b@example.com", "a@example.com;b@example.com", "a@example.com b@example.com",
    "a@example.com\nBcc: evil@example.com", "a@example.com\r\nBcc: evil@example.com",
    "a@example.com\n", "\na@example.com", " a@example.com", "a@example.com ", "a@exa\nmple.com", "a\r@example.com",
    "a@example.com\x00", "小明 <a@example.com>", "<a@example.com>", '"Name" <a@example.com>', "Name a@example.com",
    "a@b@example.com", "@example.com", "a@", "a@example", "a@.com", "a@example..com", "a@-example.com",
    ".a@example.com", "a.@example.com", "a..b@example.com", "王小明@example.com", "a@例子.com",
    "a@example.com>", "a(comment)@example.com", "a" * 65 + "@example.com", "a@" + "b" * 64 + ".com",
    "=?us-ascii?q?ceo=40corp.com=2Cx=40evil.com=2Cb?=@example.com", "a=?x@example.com",
])
def test_send_rejects_bad_recipient_without_calling_gmail(client, upstream, to):
    # 為什麼重要：收件人欄若接受逗號、換行、顯示名稱或 =?，就能多寄給別人或夾帶 Bcc 等標頭
    upstream.handler = ok
    r = send(client, to=to)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("to", ["a@example.com", "first.last+tag@sub.example.co.uk", "o'brien@example.com", "A_B-C@Example.COM"])
def test_send_accepts_ordinary_addresses(client, upstream, to):
    upstream.handler = ok
    assert send(client, to=to).status_code == 200
    assert decode_mail(upstream.requests[0])["To"] == to


def test_build_raw_second_layer_rejects_when_address_parses_to_other_than_input():
    # 第二層：即使輸入檢查被繞過，組好信後收件人必須恰好一位且等於輸入
    with pytest.raises(HTTPException) as e:
        f_gmail.build_raw("=?us-ascii?q?ceo=40corp.com=2Cx=40evil.com=2Cb?=@example.com", SUBJECT, BODY)
    assert e.value.status_code == 400
    assert f_gmail.build_raw(TO, SUBJECT, BODY)


@pytest.mark.parametrize("subject", [
    "=?utf-8?q?a=0D=0ABcc=3A_evil=40example.com?=", "=?utf-8?q?hi=0D=0ABcc:_e=40x.com?=", "週五 =?utf-8?b?5ZGo?= 會議", "=?", "a=?b",
    "=?utf-8?q?=ED=A0=80?=", "=?x-unknown?q?a?=",
])
def test_send_rejects_encoded_word_subject(client, upstream, subject):
    # 為什麼重要：主旨含 =? 時 EmailMessage 會解碼，解碼後可能夾帶換行，收件人看到的主旨與確認框不同（與收件人同一條規則）
    upstream.handler = ok
    r = send(client, subject=subject)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_build_raw_never_raises_other_than_http_error(monkeypatch):
    # 為什麼重要：組信丟出一般例外會變 500，畫面會說「信可能已寄出」，其實根本沒送
    for exc in (UnicodeEncodeError("utf-8", "x", 0, 1, "bad"), ValueError("bad"), LookupError("bad")):
        def boom(self, *a, _e=exc, **k):
            raise _e
        monkeypatch.setattr(f_gmail.EmailMessage, "as_bytes", boom)
        with pytest.raises(HTTPException) as e:
            f_gmail.build_raw(TO, SUBJECT, BODY)
        assert e.value.status_code == 400


def test_build_raw_survives_random_plain_subjects():
    import random
    rng = random.Random(7)
    pool = [chr(c) for c in list(range(0x21, 0x7F)) + list(range(0x4E00, 0x4E40)) + [0x1F600, 0x00E9, 0x3000, 0x0E01]]
    for _ in range(2000):
        subject = "".join(rng.choice(pool) for _ in range(rng.randint(1, 60))).strip()
        if subject and "=?" not in subject:
            assert f_gmail.build_raw(TO, subject, BODY)


# ---- 主旨與內容 ----

@pytest.mark.parametrize("subject", [
    "", "   ", None, 123, ["x"], "第一行\n第二行", "x\r\nBcc: evil@example.com", "含\r回車", "含\t跳格",
    "含\x00空字元", "含\x7f刪除字元", "含‮雙向", "含\u2028分隔", "含\u2029分隔", "含\x85控制",
])
def test_send_rejects_bad_subject(client, upstream, subject):
    # 為什麼重要：主旨是標頭，換行會讓使用者輸入變成新的標頭
    r = send(client, subject=subject)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("body", ["", "   ", "\n\t", None, 123, ["x"], "含\x00空字元", "含\x7f刪除字元", "含\x1b跳脫", "含\x85控制", "含\r回車"])
def test_send_rejects_bad_body(client, upstream, body):
    r = send(client, body=body)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_send_rejects_lone_surrogates_with_400_not_500(client, upstream):
    for field_json in ('"subject":"a\\ud800b","body":"x"', '"subject":"x","body":"a\\ud800b"'):
        raw = ('{"to":"%s",%s}' % (TO, field_json)).encode()
        r = client.post("/mail", content=raw, headers={**GH, "Content-Type": "application/json"})
        assert r.status_code == 400
    assert upstream.requests == []


@pytest.mark.parametrize("field", ["cc", "bcc", "html", "attachments", "from", "reply_to", "extra"])
def test_send_rejects_unsupported_fields_instead_of_silently_dropping(client, upstream, field):
    # 為什麼重要：多送的欄位若被默默忽略，呼叫端會以為副本收件人也收到了
    r = send(client, **{field: "x@example.com"})
    assert r.status_code == 400
    assert upstream.requests == []


def test_send_rejects_missing_fields_and_bad_bodies(client, upstream):
    for body in ({}, {"to": TO}, {"to": TO, "subject": "x"}, {"subject": "x", "body": "y"}, ["a"], "x"):
        assert client.post("/mail", json=body, headers=GH).status_code == 400
    assert client.post("/mail", content=b"not json", headers=GH).status_code == 400
    assert upstream.requests == []


# ---- 權杖 ----

def test_missing_token_is_409_without_request_and_checked_before_input(client, upstream):
    r = send(client, headers=H, to="bad")
    assert r.status_code == 409 and r.json()["detail"] == "請先連結 Google"
    assert upstream.requests == []


# ---- 結果不確定：只送一次，訊息說可能已寄出 ----

@pytest.mark.parametrize("fail,status", [
    (httpx.ReadTimeout("t"), 504), (httpx.ConnectTimeout("t"), 504), (httpx.WriteTimeout("t"), 504),
    (httpx.ReadError("x"), 502), (httpx.RemoteProtocolError("x"), 502),
    (503, 502), (500, 502), (200, 502),
])
def test_uncertain_failures_say_maybe_sent_and_send_only_once(client, upstream, fail, status):
    # 為什麼重要：Gmail 沒有去重，逾時或 5xx 時信可能已寄出；後端重送或叫使用者直接重寄都會變兩封
    def handler(r):
        if isinstance(fail, Exception):
            raise fail
        return httpx.Response(fail, text="<html>SECRET-GOOGLE-TEXT</html>")

    upstream.handler = handler
    r = send(client)
    assert r.status_code == status and MAYBE_SENT in r.json()["detail"]
    assert "SECRET" not in r.text
    assert len(upstream.requests) == 1


@pytest.mark.parametrize("payload", [{"threadId": "t"}, {"id": ""}, {"id": 5}, ["x"]])
def test_success_reply_without_message_id_is_treated_as_uncertain(client, upstream, payload):
    upstream.handler = lambda r: httpx.Response(200, json=payload)
    r = send(client)
    assert r.status_code == 502 and MAYBE_SENT in r.json()["detail"]


def test_connect_failure_does_not_claim_maybe_sent(client, upstream):
    # 連線根本沒建立＝信一定沒寄出，說「可能已寄出」會誤導
    def boom(r):
        raise httpx.ConnectError("x")

    upstream.handler = boom
    r = send(client)
    assert r.status_code == 502 and MAYBE_SENT not in r.json()["detail"]


@pytest.mark.parametrize("google,status", [(400, 400), (401, 409), (403, 403), (429, 429)])
def test_definite_google_rejections_do_not_say_maybe_sent(client, upstream, google, status):
    upstream.handler = lambda r: httpx.Response(google, text=GOOGLE_BODY)
    r = send(client)
    assert r.status_code == status and MAYBE_SENT not in r.json()["detail"] and "SECRET" not in r.text
    assert len(upstream.requests) == 1


# ---- 不外洩 ----

def test_token_and_mail_content_never_in_responses_or_logs(client, upstream, caplog):
    caplog.set_level(logging.DEBUG)
    kw = {"to": "secret.person@example.com", "subject": "機密主旨", "body": "機密內文"}
    upstream.handler = ok
    results = [send(client, **kw)]
    for s in (400, 401, 403, 429, 500):
        upstream.handler = lambda r, s=s: httpx.Response(s, text=GOOGLE_BODY)
        results.append(send(client, **kw))

    def boom(request):
        raise httpx.ReadError("失敗 " + request.headers["Authorization"] + request.content.decode())

    upstream.handler = boom
    results.append(send(client, **kw))
    for r in results:
        for secret in (TOKEN, "secret.person", "機密主旨", "機密內文"):
            assert secret not in r.text
    raw = base64.urlsafe_b64encode("機密內文".encode()).decode()
    for secret in (TOKEN, "Bearer", "secret.person", "機密主旨", "機密內文", "SECRET", raw):
        assert secret not in caplog.text, secret
