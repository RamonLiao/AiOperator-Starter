"""平台工具的結果整理成兩種文字：交給模型的（output_text）、給使用者看的一行（result_line）。

整段對話有字數上限，太長要縮：回通訊錄列的工具整列整列地挑——剛存、剛改的那幾筆一定留，再挑跟使用者
這句話對得上的、最新的，並寫明只列了幾筆（查通訊錄回整本；存、改只回受影響的列，一次存很多張也可能超過）；
從字串尾端硬切的話，剛存的那一筆剛好看不到，模型會回「查無此人」，使用者就再存一次。
其他結果照字數截斷，並寫明後面還有。
"""
import json
import re
import unicodedata
from typing import Any

OUTPUT_MAX_CHARS = 4000
MORE = "…（內容太長，後面還有）"
CELL_MAX = 200                 # 通訊錄單一欄位最多放幾個字：一格很長不能把其他列擠掉
BOOK_TOOLS = ("aip_card_list", "aip_card_append", "aip_card_update_row")   # data.rows 是通訊錄的列
NAME_CHARS = 20                # 結果列裡一個名稱最多幾個字
NAMES_SHOWN = 3
REASON_CHARS = 100
SUMMARY_CHARS = 200
# 要確認的工具執行後帶 summary.status；不認得的值當作結果不明
LABELS = {"done": "✓ 已完成", "partial": "部分完成", "none": "沒有完成", "unknown": "結果不明"}
NO_CONTENT = "已完成，但內容無法顯示，請到原本的地方查看，不要重做。"
MARK = "⍰"             # 看不見的字元的記號，和平台確認框一致
# 不是控制／格式字元、但畫出來看不見的
BLANK = re.compile("[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2065\u2800\u3164\ufe00-\ufe0f\uffa0"
                   "\ufff0-\ufff8\ufffc\U0001d159\U000e0000-\U000e0fff]")
# 這幾種代碼不能說「沒有執行」：可能已經做了
UNSURE = ("result_unknown", "in_progress", "confirm_expired", "result_too_large", "result_unreadable")
# 句子裡每一列都可能有的字，不拿來比對
COMMON = re.compile(r"[\s，。、？！?!,.:：「」（）()]+|幫我|請問|查詢|查一下|名片|通訊錄|電話|公司|股份|有限|資料|先生|小姐|經理|的")


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _keywords(query: str) -> tuple[list[str], list[str]]:
    """回（句子裡兩個字以上的片段，長的在前；「王先生」這種稱呼的姓）。"""
    words = {part[i:j] for part in COMMON.split(query[:200].casefold())
             for i in range(len(part)) for j in range(i + 2, min(len(part), i + 12) + 1)}
    return sorted(words, key=len, reverse=True), re.findall(r"([\u4e00-\u9fff])(?:先生|小姐)", query)


def _score(row: dict, words: list[str], surnames: list[str]) -> int:
    text = "\n".join(str(v) for v in row.values()).casefold()
    hit = next((len(w) for w in words if w in text), 0)
    if any(str(row.get("姓名", "")).startswith(s) for s in surnames):
        hit = max(hit, 2)
    return hit


def _just_saved(name: str, data: dict, rows: list[dict], args: dict) -> set[int]:
    """剛存（新的排在最後，共 added 筆）或剛改（列號相同）的是哪幾列。"""
    added = data.get("added")
    if name == "aip_card_append" and isinstance(added, int) and added > 0:
        return set(range(max(0, len(rows) - added), len(rows)))
    if name == "aip_card_update_row":
        return {i for i, row in enumerate(rows) if row.get("_row") == args.get("row_number")}
    return set()


def _fit_rows(result: dict, rows: list[dict], query: str, keep: set[int]) -> str:
    rows = [{k: v[:CELL_MAX] + "…" if isinstance(v, str) and len(v) > CELL_MAX else v
             for k, v in row.items() if v not in ("", None)} for row in rows]
    data = result["data"]
    whole = _dump({**result, "data": {**data, "rows": rows}})
    if len(whole) <= OUTPUT_MAX_CHARS:
        return whole

    def reply(picked: list[int]) -> str:
        note = f"共 {len(rows)} 筆，只列出 {len(picked)} 筆；沒列出不代表沒有"
        return _dump({**result, "data": {"note": note, **data, "rows": [rows[i] for i in sorted(picked)]}})

    words, surnames = _keywords(query)
    order = sorted(range(len(rows)), reverse=True,
                   key=lambda i: (i in keep, _score(rows[i], words, surnames), str(rows[i].get("登錄時間", "")), i))
    picked: list[int] = []
    used = len(reply(picked)) + len(str(len(rows)))      # 「只列出 M 筆」的位數先留著
    for i in order:
        cost = len(_dump(rows[i])) + 2                  # 逗號與空白
        if used + cost <= OUTPUT_MAX_CHARS:
            picked.append(i)
            used += cost
    return reply(picked)


def _summary(result: dict) -> dict:
    summary = result.get("summary")
    return summary if isinstance(summary, dict) else {}


def no_content_reply(result: Any) -> str | None:
    """做完了但平台沒有保留內容（太大、讀不出來）：直接告訴使用者的話。不是這種情況回 None。"""
    if not (isinstance(result, dict) and result.get("ok") is True and result.get("data") is None):
        return None
    summary = _summary(result)
    if summary.get("status", "done") == "done":
        return NO_CONTENT
    return f"{_plain(summary.get('text', ''), SUMMARY_CHARS)}。內容無法顯示，請到原本的地方查看，不要重做。"


def output_text(name: str, result: Any, query: str = "", args: dict | None = None) -> str:
    """query＝使用者這一輪說的話；args＝模型給工具的參數。"""
    if no_content_reply(result):          # 不把「沒有內容」當錯誤交給模型：它會以為沒做而重叫
        return _dump({"ok": True, "summary": result.get("summary"), "note": "內容沒有保留，不要重做"})
    data = result.get("data") if isinstance(result, dict) else None
    rows = data.get("rows") if isinstance(data, dict) else None
    if name in BOOK_TOOLS and isinstance(rows, list) and all(isinstance(r, dict) for r in rows):
        text = _fit_rows(result, rows, query, _just_saved(name, data, rows, args or {}))
    else:
        text = _dump(result)
    return text if len(text) <= OUTPUT_MAX_CHARS else text[:OUTPUT_MAX_CHARS] + MORE


def _ordinary(chars: str, i: int) -> bool:
    """看不見、但正常寫法需要的：表情符號的組合與樣式、漢字的異體字選擇符（人名會用到）。"""
    c, before = chars[i], chars[i - 1] if i else ""
    if not before:
        return False
    if c == "\u200d":
        return i + 1 < len(chars) and unicodedata.category(chars[i + 1]) == "So" and (
            before == "\ufe0f" or unicodedata.category(before) in ("So", "Sk"))
    if c in "\ufe0e\ufe0f":
        return unicodedata.category(before) == "So" or before in "0123456789#*"
    return "\U000e0100" <= c <= "\U000e01ef" and unicodedata.category(before) == "Lo"


def _plain(value: Any, limit: int) -> str:
    """名稱、原因都是外來的字：壓成一行、限長度。看不見的字元標出來、不默默拿掉。"""
    chars = str(value)
    shown = []
    for i, c in enumerate(chars):
        kind = unicodedata.category(c)
        if c in "\t\r\n" or kind in ("Zs", "Zl", "Zp"):
            shown.append(" ")
        elif (kind in ("Cc", "Cf", "Cs") or BLANK.match(c)) and not _ordinary(chars, i):
            shown.append(MARK)
        else:
            shown.append(c)
    text = " ".join("".join(shown).split())
    return text[:limit] + "…" if len(text) > limit else text


def _names(args: dict, result: dict) -> str:
    """這次動到誰：存名片看參數，改一筆看改完的那一列。拿不到就不寫。"""
    cards = args.get("cards")
    if isinstance(cards, list):
        values = [c.get("values") for c in cards if isinstance(c, dict)]
    else:
        data = result.get("data")
        rows = data.get("rows") if isinstance(data, dict) else None
        saved = next((r for r in rows or [] if isinstance(r, dict) and r.get("_row") == args.get("row_number")), None)
        values = [saved or args.get("values")]
    named = [v.get("姓名") or v.get("公司") for v in values if isinstance(v, dict)]
    names = [n for n in (_plain(x, NAME_CHARS) for x in named if x) if n]
    if not names:
        return ""
    more = f" 等 {len(values)} 筆" if len(names) > NAMES_SHOWN else ""
    return f"（{'、'.join(names[:NAMES_SHOWN])}{more}）"


def result_line(title: str, args: dict, result: dict) -> str:
    """畫面上的一行白話結果，由程式寫：模型怎麼轉述都不影響使用者知道到底做了沒有。不放錯誤代碼。"""
    what = _plain(title, 30) + _names(args, result)
    error = result.get("error") if isinstance(result.get("error"), dict) else {}
    invalid = error.get("code") == "invalid_args"       # 細節是給模型修參數用的，使用者看不懂
    summary = _summary(result)
    if summary:                                  # 要確認的工具執行後：ok 是 true 也可能一筆都沒成功
        label = LABELS.get(summary.get("status"), "結果不明")
        said = "參數不正確" if invalid else _plain(summary.get("text", ""), SUMMARY_CHARS)
        said = said.removeprefix(label + "，")     # 平台的結果不明那句自己也以「結果不明」開頭
        return f"{label}：{what}" + (f"。{said}" if said else "")
    if result.get("ok") is True:
        return f"✓ 已完成：{what}"
    if error.get("code") == "declined":
        return f"已取消：{what}（沒有執行）"
    if error.get("code") in UNSURE:
        return f"結果不明：{what}。請先查看資料有沒有更新"
    reason = "參數不正確" if invalid else _plain(error.get("message") or "", REASON_CHARS)
    return f"沒有執行：{what}" + (f"。{reason}" if reason else "")
