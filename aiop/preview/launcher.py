"""本機預覽用的後端入口:掛載方式與平台一致,廠商 backend.router 掛在 /v1/vendor/<項目代號> 底下。

以 `python -I launcher.py <項目資料夾> <項目代號> <port>` 執行(-I 會忽略 PYTHONPATH),故自行補 sys.path。
"""
import importlib
import re
import sys

NAME_RE = re.compile(r"^[a-z][a-z0-9_]{2,63}$")


def build_app(name, paths):
    from fastapi import FastAPI

    sys.path[:0] = list(paths)
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/healthz")
    def healthz():
        return {"ok": True}

    router = importlib.import_module("backend.router").router
    app.include_router(router, prefix="/v1/vendor/%s" % name)
    return app


def main(argv):
    if len(argv) != 3 or not NAME_RE.match(argv[1]) or not argv[2].isdigit():
        sys.stderr.write("用法: launcher.py <項目資料夾> <項目代號> <port>\n")
        return 2
    app = build_app(argv[1], [argv[0]])
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=int(argv[2]), proxy_headers=False, server_header=False)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
