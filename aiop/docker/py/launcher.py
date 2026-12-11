"""MTS 項目容器入口:把廠商 backend.router 掛在 /v1/vendor/<MTSV_ITEM> 底下。

以 `python -I` 執行(忽略 PYTHONPATH/使用者目錄),故自行補 sys.path。
"""
import importlib
import os
import re
import sys

NAME_RE = re.compile(r"^[a-z][a-z0-9_]{2,63}$")
ITEM_PATHS = ["/app/deps", "/app"]


def build_app(name, paths=None):
    from fastapi import FastAPI

    sys.path[:0] = list(paths if paths is not None else ITEM_PATHS)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/healthz")
    def healthz():
        return {"ok": True}

    router = importlib.import_module("backend.router").router
    app.include_router(router, prefix="/v1/vendor/%s" % name)
    return app


def main():
    name = os.environ.get("MTSV_ITEM", "")
    if not NAME_RE.match(name):
        sys.stderr.write("MTSV_ITEM missing or invalid\n")
        sys.exit(2)
    app = build_app(name)
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8080, proxy_headers=False, server_header=False)


if __name__ == "__main__":
    main()
