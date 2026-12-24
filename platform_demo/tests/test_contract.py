"""契約：程式實際登記的路由必須等於 ops.yaml 宣告的 API。YAML 用逐行 regex 讀，不加相依套件。"""
import re
from pathlib import Path

from backend.router import router

ROOT = Path(__file__).resolve().parent.parent
LINE_RE = re.compile(r"^\s*-\s*\{(?P<body>.*)\}\s*(#.*)?$")


def _ops_endpoints() -> list[dict]:
    rows = []
    for line in (ROOT / "ops.yaml").read_text(encoding="utf-8").splitlines():
        m = LINE_RE.match(line)
        if not m:
            continue
        fields = {}
        for part in re.split(r",\s*(?![^\[]*\])", m.group("body")):
            k, _, v = part.partition(":")
            fields[k.strip()] = v.strip()
        rows.append(fields)
    return rows


def test_ops_yaml_has_endpoints():
    # 為什麼重要：regex 讀不到任何一行時，下面的比對會變成「空集合等於空集合」而永遠綠
    assert _ops_endpoints()


def test_routes_equal_ops_yaml():
    # 為什麼重要：沒登記的 API 平台一律 404；登記了卻沒實作的會讓使用者按了才壞
    declared = {(e["method"], e["path"]) for e in _ops_endpoints()}
    actual = {(m, r.path) for r in router.routes for m in r.methods if m not in {"HEAD", "OPTIONS"}}
    assert actual == declared


def test_paid_endpoints_declare_exactly_one_fee():
    # 為什麼重要：paid 要有固定點數 points 或美元 est_usd 其中一個；沒有或兩個都填，上架掃描會退
    for e in _ops_endpoints():
        if e["kind"] == "paid":
            fees = [e[k] for k in ("points", "est_usd") if k in e]
            assert len(fees) == 1 and float(fees[0]) >= 0, e


def test_backend_has_no_dynamic_route_registration():
    # 為什麼重要：上架掃描會退 include_router 與非字面路由；各能力檔只能用 @router.<方法>("/字面路徑")
    for py in (ROOT / "backend").glob("*.py"):
        text = py.read_text(encoding="utf-8")
        assert "include_router" not in text, py.name
        assert "add_api_route" not in text, py.name
