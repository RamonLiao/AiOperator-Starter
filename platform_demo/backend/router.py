"""共用 router：只負責匯入各能力檔。路由由各能力檔用 @router.<方法>("/字面路徑") 登記。

此檔由 tools/generate.mjs 產生，請勿手改；要增減能力請改 tools/features/ 後執行 npm run demo:generate。
"""
from .base import router
from . import f_kv  # noqa: F401
from . import f_files  # noqa: F401
from . import f_fetch  # noqa: F401
from . import f_llm  # noqa: F401
from . import f_ocr  # noqa: F401
from . import f_places  # noqa: F401
from . import f_search  # noqa: F401
from . import f_calendar  # noqa: F401
from . import f_drive  # noqa: F401
from . import f_forms  # noqa: F401
from . import f_gmail  # noqa: F401
from . import f_sheets  # noqa: F401
from . import f_line  # noqa: F401
from . import f_tdx  # noqa: F401
from . import f_states  # noqa: F401

__all__ = ["router"]
