"""
Gemini REST API 封裝模組
- 僅連線 Google 官方 https://generativelanguage.googleapis.com/v1beta
- 支援動態查詢可用模型清單（自動將最新 Gemini 4 / Gemini 3 系列排在前面）
- 支援文學作品逐句對齊翻譯（含雙關譯註與台灣高中以上單字表）、學術論文分段翻譯與結構化摘要
- 不硬編碼任何 API Key
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

API_BASE = "https://generativelanguage.googleapis.com/v1beta"


class GeminiAPIError(Exception):
    """對使用者友善的繁體中文 Gemini API 錯誤。"""


def _clean_api_key(raw_key: str) -> str:
    key = (raw_key or "").strip().strip('"').strip("'").strip()
    if not key:
        raise GeminiAPIError("尚未設定 Gemini API Key，請先點擊右上角「API 設定」填入您的金鑰。")
    return key


def _http_json(
    url: str,
    method: str = "GET",
    payload: Optional[Dict[str, Any]] = None,
    timeout: int = 120,
) -> Dict[str, Any]:
    headers = {"Content-Type": "application/json; charset=utf-8"}
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw)
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", errors="replace")
            err_json = json.loads(body)
            detail = err_json.get("error", {}).get("message", "") or body
        except Exception:
            detail = body or str(e)

        low = detail.lower()
        if e.code == 400 and ("api key not valid" in low or "api_key_invalid" in low):
            raise GeminiAPIError("API Key 無效，請確認是否完整複製自 Google AI Studio（通常以 AIza 開頭）。")
        if e.code == 403:
            raise GeminiAPIError(f"權限不足（HTTP 403）：您的 API Key 或計費層級可能尚未開通此模型。原始訊息：{detail}")
        if e.code == 404:
            raise GeminiAPIError(f"找不到指定的模型（HTTP 404）：請點「更新模型清單」選擇可用模型。原始訊息：{detail}")
        if e.code == 429:
            raise GeminiAPIError("已達 API 速率或配額上限（HTTP 429），請稍候片刻再試，或切換至其他可用模型。")
        raise GeminiAPIError(f"Gemini API 請求失敗（HTTP {e.code}）：{detail}")
    except urllib.error.URLError as e:
        raise GeminiAPIError(f"無法連線至 Google Gemini 伺服器，請檢查網路連線：{e.reason}")
    except TimeoutError:
        raise GeminiAPIError("連線至 Gemini 伺服器逾時，請稍後再試或縮小單次翻譯篇幅。")
    except json.JSONDecodeError:
        raise GeminiAPIError("無法解析 Gemini 伺服器回傳的回應格式。")


def _model_sort_key(model_id: str) -> Tuple[int, int, int, str]:
    """將最新世代模型排在最前面（例如 gemini-4-* > gemini-3.* > gemini-2.5-*）。"""
    mid = model_id.lower()
    # 抓取版本號，例如 gemini-4-carbon -> (4, 0), gemini-3.6-flash -> (3, 6)
    m = re.search(r"gemini-(\d+)(?:\.(\d+))?", mid)
    major = int(m.group(1)) if m else 0
    minor = int(m.group(2)) if (m and m.group(2)) else 0

    tier_rank = 0
    if "carbon" in mid:
        tier_rank = 50
    elif "neon" in mid:
        tier_rank = 45
    elif "pro" in mid:
        tier_rank = 40
    elif "hydrogen" in mid:
        tier_rank = 35
    elif "flash" in mid and "lite" not in mid:
        tier_rank = 30
    elif "flash-lite" in mid or "8b" in mid:
        tier_rank = 20
    else:
        tier_rank = 10

    # 穩定版略優先於 exp/preview（同等級時）
    preview_penalty = -1 if ("preview" in mid or "exp" in mid) else 0
    return (-major, -minor, -(tier_rank + preview_penalty), mid)


def list_models(api_key: str) -> List[Dict[str, str]]:
    """呼叫 GET /v1beta/models，回傳支援 generateContent 的最新可用生成模型清單。"""
    key = _clean_api_key(api_key)
    models: List[Dict[str, str]] = []
    page_token: Optional[str] = None

    excluded_keywords = (
        "embedding",
        "imagen",
        "veo",
        "aqa",
        "tts",
        "audio",
        "robotics",
        "computer-use",
        "learnlm",
        "gemma",
    )

    while True:
        params = {"key": key, "pageSize": "100"}
        if page_token:
            params["pageToken"] = page_token
        url = f"{API_BASE}/models?{urllib.parse.urlencode(params)}"
        data = _http_json(url, method="GET", timeout=30)

        for item in data.get("models", []):
            methods = item.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            full_name = item.get("name", "")
            model_id = full_name.replace("models/", "", 1) if full_name.startswith("models/") else full_name
            low = model_id.lower()
            if not low.startswith("gemini"):
                continue
            if any(bad in low for bad in excluded_keywords):
                continue
            models.append(
                {
                    "id": model_id,
                    "display_name": item.get("displayName") or model_id,
                    "description": item.get("description") or "",
                }
            )

        page_token = data.get("nextPageToken")
        if not page_token:
            break

    # 去重並依世代優先排序
    seen = set()
    unique: List[Dict[str, str]] = []
    for m in sorted(models, key=lambda x: _model_sort_key(x["id"])):
        if m["id"] not in seen:
            seen.add(m["id"])
            unique.append(m)
    return unique


def _check_candidate_finish_reason(candidate: Dict[str, Any]) -> None:
    """檢查候選回覆的 finishReason，明確處理 RECITATION 版權複述保護。"""
    reason = str((candidate or {}).get("finishReason") or "").strip().upper()
    if reason == "RECITATION":
        raise GeminiAPIError(
            "內容觸發 Gemini 版權／文本複述保護（RECITATION），請減少單次上傳的圖片頁數（建議一次 1～3 頁）或縮短段落後重試。"
        )


_PROTECTED_DOT = "\uE000"
_ABBREV_PATTERN = re.compile(
    r"\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Fig|Figs|Eq|Eqs|Tab|Sec|Ch|Vol|No|pp|vs|etc|cf|al|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.",
    re.IGNORECASE,
)
_MULTI_DOT_ABBREV = re.compile(r"\b(?:e\.g\.|i\.e\.|U\.S\.A?\.|U\.K\.|Ph\.D\.|a\.m\.|p\.m\.)", re.IGNORECASE)
_DECIMAL_PATTERN = re.compile(r"(?<=\d)\.(?=\d)")
_INITIAL_PATTERN = re.compile(r"\b([A-Z])\.(?=\s+[A-Z])")
_SENT_SPLIT_PATTERN = re.compile(r'(?<=[.!?。！？])(?:["\'”’)\]]+)?\s+')


def split_sentences_local(text: str, start_id: int = 1) -> List[Dict[str, Any]]:
    """
    在 Python 本地將原文切分為編號句子（[{id, src}, ...]），避免讓 Gemini 重複輸出原文觸發 RECITATION。
    妥善保護常見英文縮寫（Mr., Dr., Fig., et al., e.g., i.e.）、姓名縮寫與小數點，不誤切句。
    """
    raw = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not raw:
        return []

    paragraphs = [p.strip() for p in re.split(r"\n+", raw) if p.strip()]
    result: List[Dict[str, Any]] = []
    next_id = int(start_id)

    for para in paragraphs:
        protected = _MULTI_DOT_ABBREV.sub(lambda m: m.group(0).replace(".", _PROTECTED_DOT), para)
        protected = _ABBREV_PATTERN.sub(lambda m: m.group(0).replace(".", _PROTECTED_DOT), protected)
        protected = _DECIMAL_PATTERN.sub(_PROTECTED_DOT, protected)
        protected = _INITIAL_PATTERN.sub(lambda m: m.group(1) + _PROTECTED_DOT, protected)

        parts = _SENT_SPLIT_PATTERN.split(protected)
        for part in parts:
            restored = part.replace(_PROTECTED_DOT, ".").strip()
            if restored:
                result.append({"id": next_id, "src": restored})
                next_id += 1

    return result


def _merge_translations_with_local(
    local_sents: List[Dict[str, Any]],
    raw_items: List[Any],
    include_note: bool = False,
) -> List[Dict[str, Any]]:
    """依 id 將模型回傳的譯文（tgt／note）與本地切分的原文（src）合併。"""
    by_id: Dict[int, Dict[str, Any]] = {}
    ordered_fallback: List[Dict[str, Any]] = []

    for item in raw_items or []:
        if not isinstance(item, dict):
            continue
        ordered_fallback.append(item)
        raw_id = item.get("id")
        try:
            if raw_id is not None:
                by_id[int(raw_id)] = item
        except (ValueError, TypeError):
            pass

    merged: List[Dict[str, Any]] = []
    for idx, src_item in enumerate(local_sents):
        sid = src_item["id"]
        matched = by_id.get(sid)
        if matched is None and idx < len(ordered_fallback):
            matched = ordered_fallback[idx]

        tgt = str((matched or {}).get("tgt") or "").strip()
        entry: Dict[str, Any] = {"id": sid, "src": src_item["src"], "tgt": tgt}
        if include_note:
            note_raw = (matched or {}).get("note")
            entry["note"] = str(note_raw).strip() if note_raw is not None and str(note_raw).strip() else None
        merged.append(entry)

    return merged


def _extract_json_object(raw_text: str) -> Dict[str, Any]:
    """從模型文字中穩健剝除 Markdown 圍欄並擷取最外層 JSON 物件。"""
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()

    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end != -1 and end > start:
        candidate = text[start : end + 1]
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError as exc:
            raise GeminiAPIError(f"模型回傳的 JSON 格式不完整，請重試一次（{exc}）。")

    raise GeminiAPIError("模型未回傳有效的 JSON 結構，請稍後重試或切換其他模型。")


def _build_content_parts(
    prompt: str,
    images: Optional[List[Dict[str, str]]] = None,
) -> List[Dict[str, Any]]:
    """組裝 Gemini generateContent 的 parts（文字提示＋選填圖片 inlineData）。"""
    parts: List[Dict[str, Any]] = [{"text": prompt}]
    for img in images or []:
        if not isinstance(img, dict):
            continue
        raw_b64 = str(img.get("data_base64") or "").strip()
        if not raw_b64:
            continue
        mime = str(img.get("mime_type") or "").strip()
        if raw_b64.startswith("data:") and "," in raw_b64:
            header, b64_payload = raw_b64.split(",", 1)
            if not mime and ";base64" in header:
                mime = header[5 : header.index(";base64")].strip()
        else:
            b64_payload = raw_b64
        if not mime or not mime.startswith("image/"):
            mime = "image/png"
        if b64_payload:
            parts.append({"inlineData": {"mimeType": mime, "data": b64_payload}})
    return parts


def _generate_json(
    api_key: str,
    model: str,
    prompt: str,
    temperature: float = 0.3,
    timeout: int = 120,
    images: Optional[List[Dict[str, str]]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """呼叫 generateContent 並要求 JSON；若模型不支援 responseMimeType 則自動退回純文字 JSON 解析。"""
    key = _clean_api_key(api_key)
    model_id = (model or "").strip()
    if not model_id:
        raise GeminiAPIError("請先選擇或輸入要使用的 Gemini 模型 ID。")

    url = f"{API_BASE}/models/{urllib.parse.quote(model_id, safe='')}:generateContent?key={urllib.parse.quote(key, safe='')}"
    request_parts = _build_content_parts(prompt, images)

    body_json_mode: Dict[str, Any] = {
        "contents": [{"parts": request_parts}],
        "generationConfig": {
            "temperature": temperature,
            "responseMimeType": "application/json",
        },
    }

    try:
        resp = _http_json(url, method="POST", payload=body_json_mode, timeout=timeout)
    except GeminiAPIError as exc:
        # 若特定模型不支援 responseMimeType，自動退回一般模式
        msg = str(exc).lower()
        if "responsemimetype" in msg or "json mode" in msg or "mime type" in msg:
            body_plain: Dict[str, Any] = {
                "contents": [{"parts": request_parts}],
                "generationConfig": {"temperature": temperature},
            }
            resp = _http_json(url, method="POST", payload=body_plain, timeout=timeout)
        else:
            raise

    candidates = resp.get("candidates") or []
    if not candidates:
        block_reason = (resp.get("promptFeedback") or {}).get("blockReason")
        if block_reason:
            raise GeminiAPIError(f"請求遭到安全過濾器阻擋（原因：{block_reason}）。")
        raise GeminiAPIError("Gemini 未回傳任何候選內容，請稍後再試。")

    _check_candidate_finish_reason(candidates[0])

    parts = (candidates[0].get("content") or {}).get("parts") or []
    raw_text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    if not raw_text.strip():
        raise GeminiAPIError("Gemini 回傳了空白內容，請稍後再試。")

    parsed = _extract_json_object(raw_text)
    usage = resp.get("usageMetadata") or {}
    return parsed, usage


def translate_literature(
    api_key: str,
    model: str,
    text: str = "",
    images: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """
    文學作品模式：
    - 純文字輸入：在本地切句編號，要求 Gemini 只回傳 id、tgt、note 與 vocab（禁止重複輸出 src），降低 RECITATION 風險。
    - 圖片輸入：由 Gemini 辨識圖片正文並回傳 src、tgt、note 與 vocab。
    """
    cleaned = (text or "").strip()
    img_list = [img for img in (images or []) if isinstance(img, dict) and img.get("data_base64")]
    if not cleaned and not img_list:
        raise GeminiAPIError("請先貼上要翻譯的文學文本，或上傳至少一張書頁圖片。")

    if not img_list:
        local_sents = split_sentences_local(cleaned, start_id=1)
        numbered_lines = "\n".join(f"[{s['id']}] {s['src']}" for s in local_sents)

        prompt = f"""你是一位精通外語文學與繁體中文（台灣慣用語）的專業文學譯者與英文教學專家。
以下已將外語文學原文按句切分並編號，請完成兩項任務並嚴格以單一 JSON 物件回傳（不要加上任何 JSON 以外的文字）：

【任務一：逐句編號文學翻譯（sentences）】
1. 針對每一個編號 `id`，在 `tgt` 寫出對應的繁體中文翻譯。**嚴禁在 JSON 中重複輸出原文 `src` 欄位**，以節省輸出並避免觸發複述保護。
2. 在保留原文語意、語氣、意象與情感張力的前提下，遇到道地俚語、雙關語（pun）、文化笑話或修辭時，請翻成自然流暢、有韻味的繁體中文，不必為了表面字對字而翻得生硬。
3. 請務必為每一個輸入編號都產出對應的 `id` 與 `tgt`。
4. 若某一句包含雙關語、文化典故或較大幅度意譯，請在該句的 `note` 欄位用 1～2 句簡短說明原文的梗或字面意義；一般無需特別說明的句子，`note` 請填 `null`。

【任務二：台灣高中程度（含）以上單字與片語表（vocab）】
1. 從原文挑選屬於「台灣高中英文程度（含）以上」的重要單字與慣用片語（約大考中心 7000 單字 Level 3～6、大學詞彙、進階文學片語，約 CEFR B1+～C2）。
2. 請嚴格排除國小與國中基礎單字（例如 happy, house, people, walk, important 等）。
3. 每個項目請提供：`word`（原形單字或片語）、`pos`（詞性，如 n. / v. / adj. / adv. / phr.）、`meaning`（核心中文釋義）、`context_meaning`（在此段語境中的確切含義）、`level`（請從「高中基礎 (Level 3-4)」、「高中進階 (Level 5-6)」、「大學／文學進階」擇一標註）。

【嚴格 JSON 輸出格式（禁止輸出 src）】
{{
  "sentences": [
    {{
      "id": 1,
      "tgt": "對應的道地繁體中文翻譯。",
      "note": null
    }}
  ],
  "vocab": [
    {{
      "word": "ephemeral",
      "pos": "adj.",
      "meaning": "短暫的、朝生暮死的",
      "context_meaning": "在此句中形容青春記憶轉瞬即逝",
      "level": "大學／文學進階"
    }}
  ]
}}

【已編號的原文如下】
{numbered_lines}"""

        parsed, usage = _generate_json(api_key, model, prompt, temperature=0.35, timeout=120)
        sentences = _merge_translations_with_local(
            local_sents,
            parsed.get("sentences") or [],
            include_note=True,
        )
    else:
        input_blocks: List[str] = [
            f"【圖片輸入】\n"
            f"已附上 {len(img_list)} 張外語文學書頁／截圖。請依圖片順序完整辨識其中的外語正文"
            f"（自動忽略頁碼、頁首書名與無關邊框），並將辨識後的原文逐句填入 `sentences[].src`。"
        ]
        if cleaned:
            input_blocks.append(f"【補充文字輸入】\n{cleaned}")
        input_section = "\n\n".join(input_blocks)

        prompt = f"""你是一位精通外語文學與繁體中文（台灣慣用語）的專業文學譯者與英文教學專家。
請處理以下外語文學內容，完成兩項任務並嚴格以單一 JSON 物件回傳（不要加上任何 JSON 以外的文字）：

【任務一：逐句對齊文學翻譯（sentences）】
1. 將原文自然切分為句子，保留原文每一句的完整性於 `src`，並在 `tgt` 寫出對應的繁體中文翻譯。
2. 在保留原文語意、語氣、意象與情感張力的前提下，遇到道地俚語、雙關語（pun）、文化笑話或修辭時，請翻成自然流暢、有韻味的繁體中文，不必為了表面字對字而翻得生硬。
3. 透過「逐句編號對齊（id: 1, 2, 3...）」，確保讀者永遠能從每一句譯文對應回原文。
4. 若某一句包含雙關語、文化典故或較大幅度意譯，請在該句的 `note` 欄位用 1～2 句簡短說明原文的梗或字面意義；一般無需特別說明的句子，`note` 請填 `null`。

【任務二：台灣高中程度（含）以上單字與片語表（vocab）】
1. 從原文挑選屬於「台灣高中英文程度（含）以上」的重要單字與慣用片語（約大考中心 7000 單字 Level 3～6、大學詞彙、進階文學片語，約 CEFR B1+～C2）。
2. 請嚴格排除國小與國中基礎單字（例如 happy, house, people, walk, important 等）。
3. 每個項目請提供：`word`（原形單字或片語）、`pos`（詞性，如 n. / v. / adj. / adv. / phr.）、`meaning`（核心中文釋義）、`context_meaning`（在此段語境中的確切含義）、`level`（請從「高中基礎 (Level 3-4)」、「高中進階 (Level 5-6)」、「大學／文學進階」擇一標註）。

【嚴格 JSON 輸出格式】
{{
  "sentences": [
    {{
      "id": 1,
      "src": "Original sentence.",
      "tgt": "對應的道地繁體中文翻譯。",
      "note": null
    }}
  ],
  "vocab": [
    {{
      "word": "ephemeral",
      "pos": "adj.",
      "meaning": "短暫的、朝生暮死的",
      "context_meaning": "在此句中形容青春記憶轉瞬即逝",
      "level": "大學／文學進階"
    }}
  ]
}}

{input_section}"""

        parsed, usage = _generate_json(
            api_key,
            model,
            prompt,
            temperature=0.35,
            timeout=150,
            images=img_list,
        )

        raw_sentences = parsed.get("sentences") or []
        sentences = []
        for idx, item in enumerate(raw_sentences, start=1):
            if not isinstance(item, dict):
                continue
            src = str(item.get("src") or "").strip()
            tgt = str(item.get("tgt") or "").strip()
            note_raw = item.get("note")
            note = str(note_raw).strip() if note_raw is not None and str(note_raw).strip() else None
            if src or tgt:
                sentences.append({"id": idx, "src": src, "tgt": tgt, "note": note})

    raw_vocab = parsed.get("vocab") or []
    vocab: List[Dict[str, str]] = []
    for item in raw_vocab:
        if not isinstance(item, dict):
            continue
        word = str(item.get("word") or "").strip()
        if not word:
            continue
        vocab.append(
            {
                "word": word,
                "pos": str(item.get("pos") or "").strip(),
                "meaning": str(item.get("meaning") or "").strip(),
                "context_meaning": str(item.get("context_meaning") or "").strip(),
                "level": str(item.get("level") or "高中進階 (Level 5-6)").strip(),
            }
        )

    return {"sentences": sentences, "vocab": vocab, "usage": usage}


def translate_paper_chunk(
    api_key: str,
    model: str,
    chunk_text: str,
    start_id: int = 1,
) -> Dict[str, Any]:
    """學術 Paper 模式（單段翻譯）：本地切句編號，要求 Gemini 只回傳 id 與 tgt（禁止重複輸出 src）。"""
    cleaned = (chunk_text or "").strip()
    if not cleaned:
        return {"sentences": [], "usage": {}}

    local_sents = split_sentences_local(cleaned, start_id=start_id)
    if not local_sents:
        return {"sentences": [], "usage": {}}

    numbered_lines = "\n".join(f"[{s['id']}] {s['src']}" for s in local_sents)

    prompt = f"""你是一位專業的學術論文翻譯專家，以下已將英文論文段落按句切分並編號，請逐句翻譯為忠實、精確、流暢的繁體中文（台灣學術慣用語）。

【翻譯規範】
1. 嚴格忠實於原文專業定義與邏輯，不得自行刪減數據、條件或改寫研究結論。
2. 關鍵學術專有名詞、模型或演算法名稱在首次出現或關鍵處保留英文括號對照，例如：`注意力機制（Attention Mechanism）`。
3. 數學符號、變數名稱、引用標記（如 [1], Eq. (2), Table 1）請原樣保留。
4. 請針對每一個編號 `id` 只輸出 `id` 與 `tgt`，**嚴禁在 JSON 中重複輸出原文 `src` 欄位**（以防觸發複述保護並節省 Token）。

【嚴格 JSON 輸出格式（禁止輸出 src）】
{{
  "sentences": [
    {{
      "id": {start_id},
      "tgt": "我們提出了一種新穎的架構⋯⋯"
    }}
  ]
}}

【已編號的論文原文如下】
{numbered_lines}"""

    parsed, usage = _generate_json(api_key, model, prompt, temperature=0.2, timeout=120)
    sentences = _merge_translations_with_local(
        local_sents,
        parsed.get("sentences") or [],
        include_note=False,
    )

    return {"sentences": sentences, "usage": usage}


def summarize_paper(api_key: str, model: str, full_text: str) -> Dict[str, Any]:
    """學術 Paper 模式：產出結構化繁體中文精讀摘要，供匯出「摘要精讀版 PDF」。"""
    cleaned = (full_text or "").strip()
    if not cleaned:
        raise GeminiAPIError("目前尚未載入論文全文，請先匯入 PDF 檔案。")

    # Gemini 支援長上下文，仍設安全字元上限避免極端超大檔案造成逾時
    max_chars = 250_000
    excerpt = cleaned[:max_chars]

    prompt = f"""你是一位頂尖學術論文導讀專家。請深度消化以下論文全文，以繁體中文（台灣學術慣用語）產出一份清晰、精準、可直接快速讀懂整篇論文的「結構化精讀摘要」。
關鍵專有名詞請保留英文括號對照，並嚴格輸出為單一 JSON 物件（不要包含任何 JSON 以外的文字）：

{{
  "title": "論文標題（若原文有英文標題請附中英對照）",
  "topic": "研究領域與核心主題（1～2 句話精準定位）",
  "problem_and_motivation": "研究問題與動機：現有方法有哪些痛點？為什麼這篇研究很重要？",
  "methodology": "核心方法與架構：作者提出什麼技術、模型或理論框架？運作邏輯為何？",
  "experiments_and_findings": "實驗設定與關鍵結果：用了哪些資料集／基準？最重要的量化數據與圖表結論是什麼？",
  "contributions_and_limitations": "主要貢獻與研究限制：這篇論文的價值以及作者提到（或可觀察到）的限制與未來方向？",
  "key_takeaways": [
    "一句話重點 1",
    "一句話重點 2",
    "一句話重點 3"
  ]
}}

【論文內容如下】
{excerpt}"""

    parsed, usage = _generate_json(api_key, model, prompt, temperature=0.25, timeout=150)

    summary = {
        "title": str(parsed.get("title") or "未命名論文").strip(),
        "topic": str(parsed.get("topic") or "").strip(),
        "problem_and_motivation": str(parsed.get("problem_and_motivation") or "").strip(),
        "methodology": str(parsed.get("methodology") or "").strip(),
        "experiments_and_findings": str(parsed.get("experiments_and_findings") or "").strip(),
        "contributions_and_limitations": str(parsed.get("contributions_and_limitations") or "").strip(),
        "key_takeaways": [
            str(x).strip()
            for x in (parsed.get("key_takeaways") or [])
            if str(x).strip()
        ],
    }
    return {"summary": summary, "usage": usage}
