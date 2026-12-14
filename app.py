"""
個人安全桌面文本翻譯器（My Translator）主程式
- 使用 PyWebView 建立獨立 Windows 桌面視窗
- 金鑰與主題偏好僅保存於本機 config.json（絕不硬編碼、絕不上傳第三方）
- 啟動時絕不自動呼叫 Gemini API
"""

from __future__ import annotations

import base64
import csv
import json
import mimetypes
import os
import tempfile
from typing import Any, Dict, List, Optional

import webview

import gemini_client
import pdf_engine

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(BASE_DIR, "config.json")
UI_INDEX = os.path.join(BASE_DIR, "ui", "index.html")


def _clamp_int(value: Any, default: int, min_val: int, max_val: int) -> int:
    try:
        num = int(value)
    except (ValueError, TypeError):
        return default
    return max(min_val, min(max_val, num))


def _default_config() -> Dict[str, Any]:
    return {
        "api_key": "",
        "model": "",
        "theme": "light",
        "layout_mode": "split",
        "split_ratio": 50,
        "font_size": 16,
    }


def _load_config() -> Dict[str, Any]:
    if not os.path.isfile(CONFIG_PATH):
        return _default_config()
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                return {
                    "api_key": str(data.get("api_key") or ""),
                    "model": str(data.get("model") or ""),
                    "theme": "dark" if data.get("theme") == "dark" else "light",
                    "layout_mode": "stacked" if data.get("layout_mode") == "stacked" else "split",
                    "split_ratio": _clamp_int(data.get("split_ratio"), 50, 30, 70),
                    "font_size": _clamp_int(data.get("font_size"), 16, 14, 22),
                }
    except Exception:
        pass
    return _default_config()


def _save_config(cfg: Dict[str, Any]) -> None:
    payload = {
        "api_key": str(cfg.get("api_key") or "").strip(),
        "model": str(cfg.get("model") or "").strip(),
        "theme": "dark" if cfg.get("theme") == "dark" else "light",
        "layout_mode": "stacked" if cfg.get("layout_mode") == "stacked" else "split",
        "split_ratio": _clamp_int(cfg.get("split_ratio"), 50, 30, 70),
        "font_size": _clamp_int(cfg.get("font_size"), 16, 14, 22),
    }
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def _mask_key(key: str) -> str:
    k = (key or "").strip()
    if len(k) <= 8:
        return "••••••••" if k else ""
    return f"{k[:6]}••••••{k[-4:]}"


class TranslatorAPI:
    """暴露給前端 window.pywebview.api 的橋接方法。"""

    def __init__(self) -> None:
        self._window: Optional[webview.Window] = None
        self._config = _load_config()

    def bind_window(self, window: webview.Window) -> None:
        self._window = window

    def get_initial_state(self) -> Dict[str, Any]:
        """取得初始本機設定（絕不呼叫任何外部 API）。"""
        self._config = _load_config()
        key = self._config.get("api_key", "")
        return {
            "ok": True,
            "has_api_key": bool(key),
            "api_key_masked": _mask_key(key),
            "model": self._config.get("model", ""),
            "theme": self._config.get("theme", "light"),
            "layout_mode": self._config.get("layout_mode", "split"),
            "split_ratio": self._config.get("split_ratio", 50),
            "font_size": self._config.get("font_size", 16),
        }

    def save_api_key(self, api_key: str) -> Dict[str, Any]:
        cleaned = (api_key or "").strip().strip('"').strip("'").strip()
        self._config["api_key"] = cleaned
        _save_config(self._config)
        return {
            "ok": True,
            "has_api_key": bool(cleaned),
            "api_key_masked": _mask_key(cleaned),
        }

    def save_model(self, model: str) -> Dict[str, Any]:
        self._config["model"] = (model or "").strip()
        _save_config(self._config)
        return {"ok": True, "model": self._config["model"]}

    def set_theme(self, theme: str) -> Dict[str, Any]:
        self._config["theme"] = "dark" if theme == "dark" else "light"
        _save_config(self._config)
        return {"ok": True, "theme": self._config["theme"]}

    def save_ui_prefs(self, prefs: Dict[str, Any]) -> Dict[str, Any]:
        """儲存閱讀版面配置偏好（排列模式、左右欄寬比例、字體大小）至本機 config.json。"""
        if not isinstance(prefs, dict):
            return {"ok": False, "error": "無效的版面設定格式。"}
        if "layout_mode" in prefs:
            self._config["layout_mode"] = "stacked" if prefs["layout_mode"] == "stacked" else "split"
        if "split_ratio" in prefs:
            self._config["split_ratio"] = _clamp_int(prefs["split_ratio"], 50, 30, 70)
        if "font_size" in prefs:
            self._config["font_size"] = _clamp_int(prefs["font_size"], 16, 14, 22)
        if "theme" in prefs:
            self._config["theme"] = "dark" if prefs["theme"] == "dark" else "light"
        _save_config(self._config)
        return {
            "ok": True,
            "layout_mode": self._config["layout_mode"],
            "split_ratio": self._config["split_ratio"],
            "font_size": self._config["font_size"],
            "theme": self._config["theme"],
        }

    def fetch_models(self) -> Dict[str, Any]:
        """使用者主動點擊「更新模型清單」時，動態呼叫 GET /v1beta/models。"""
        try:
            models = gemini_client.list_models(self._config.get("api_key", ""))
            return {"ok": True, "models": models}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def pick_literature_images(self) -> Dict[str, Any]:
        """開啟原生檔案選擇視窗選取一張或多張文學書頁圖片（PNG / JPG / JPEG / WEBP）。"""
        if not self._window:
            return {"ok": False, "error": "視窗尚未初始化。"}
        try:
            selected = self._window.create_file_dialog(
                webview.OPEN_DIALOG,
                allow_multiple=True,
                file_types=("圖片檔案 (*.png;*.jpg;*.jpeg;*.webp)",),
            )
            if not selected:
                return {"ok": False, "cancelled": True}
            paths = list(selected) if isinstance(selected, (list, tuple)) else [str(selected)]
            allowed_ext = {".png", ".jpg", ".jpeg", ".webp"}
            images: List[Dict[str, str]] = []
            for p in paths:
                if not os.path.isfile(p):
                    continue
                ext = os.path.splitext(p)[1].lower()
                if ext not in allowed_ext:
                    continue
                mime, _ = mimetypes.guess_type(p)
                if not mime or not mime.startswith("image/"):
                    mime = "image/jpeg" if ext in (".jpg", ".jpeg") else f"image/{ext.lstrip('.')}"
                with open(p, "rb") as f:
                    b64 = base64.b64encode(f.read()).decode("ascii")
                images.append(
                    {
                        "name": os.path.basename(p),
                        "mime_type": mime,
                        "data_base64": f"data:{mime};base64,{b64}",
                    }
                )
            if not images:
                return {"ok": False, "error": "未選取支援的圖片格式（PNG / JPG / WEBP）。"}
            return {"ok": True, "images": images}
        except Exception as exc:
            return {"ok": False, "error": f"圖片讀取失敗：{exc}"}

    def translate_literature(
        self,
        text: str,
        model: str,
        images: Optional[List[Dict[str, str]]] = None,
    ) -> Dict[str, Any]:
        try:
            use_model = (model or "").strip() or self._config.get("model", "")
            result = gemini_client.translate_literature(
                self._config.get("api_key", ""),
                use_model,
                text=text,
                images=images,
            )
            return {"ok": True, **result}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def pick_and_load_pdf(self) -> Dict[str, Any]:
        """開啟原生檔案選擇視窗選取 .pdf 並於本機抽取文字與分段。"""
        if not self._window:
            return {"ok": False, "error": "視窗尚未初始化。"}
        try:
            selected = self._window.create_file_dialog(
                webview.OPEN_DIALOG,
                allow_multiple=False,
                file_types=("PDF 文件 (*.pdf)",),
            )
            if not selected:
                return {"ok": False, "cancelled": True}
            file_path = selected[0] if isinstance(selected, (list, tuple)) else str(selected)
            data = pdf_engine.extract_pdf(file_path)
            return {"ok": True, **data}
        except Exception as exc:
            return {"ok": False, "error": f"PDF 讀取失敗：{exc}"}

    def load_pdf_base64(self, filename: str, b64_content: str) -> Dict[str, Any]:
        """支援前端拖曳 .pdf 檔案（以 Base64 傳至本機 PyMuPDF 解析，立即清除暫存檔）。"""
        temp_path = ""
        try:
            raw = b64_content.split(",", 1)[1] if "," in b64_content else b64_content
            pdf_bytes = base64.b64decode(raw)
            fd, temp_path = tempfile.mkstemp(suffix=".pdf", prefix="my_translator_drop_")
            with os.fdopen(fd, "wb") as f:
                f.write(pdf_bytes)
            data = pdf_engine.extract_pdf(temp_path, display_name=filename or "paper.pdf")
            return {"ok": True, **data}
        except Exception as exc:
            return {"ok": False, "error": f"PDF 解析失敗：{exc}"}
        finally:
            if temp_path and os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except OSError:
                    pass

    def translate_paper_chunk(self, chunk_text: str, start_id: int, model: str) -> Dict[str, Any]:
        try:
            use_model = (model or "").strip() or self._config.get("model", "")
            result = gemini_client.translate_paper_chunk(
                self._config.get("api_key", ""),
                use_model,
                chunk_text,
                start_id=int(start_id or 1),
            )
            return {"ok": True, **result}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def summarize_paper(self, full_text: str, model: str) -> Dict[str, Any]:
        try:
            use_model = (model or "").strip() or self._config.get("model", "")
            result = gemini_client.summarize_paper(
                self._config.get("api_key", ""),
                use_model,
                full_text,
            )
            return {"ok": True, **result}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def _ask_save_path(self, default_name: str, file_types: tuple) -> Optional[str]:
        if not self._window:
            raise RuntimeError("視窗尚未初始化。")
        result = self._window.create_file_dialog(
            webview.SAVE_DIALOG,
            save_filename=default_name,
            file_types=file_types,
        )
        if not result:
            return None
        return result[0] if isinstance(result, (list, tuple)) else str(result)

    def export_summary_pdf(self, summary: Dict[str, Any], source_filename: str) -> Dict[str, Any]:
        try:
            stem = os.path.splitext(source_filename or "paper")[0]
            out_path = self._ask_save_path(f"{stem}_摘要精讀版.pdf", ("PDF 文件 (*.pdf)",))
            if not out_path:
                return {"ok": False, "cancelled": True}
            if not out_path.lower().endswith(".pdf"):
                out_path += ".pdf"
            html_doc = pdf_engine.build_summary_pdf_html(summary, source_filename)
            saved = pdf_engine.export_html_to_pdf(html_doc, out_path)
            return {"ok": True, "path": saved}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def export_translation_pdf(
        self,
        sentences: List[Dict[str, Any]],
        source_filename: str,
        layout: str = "bilingual",
    ) -> Dict[str, Any]:
        try:
            stem = os.path.splitext(source_filename or "paper")[0]
            suffix = "雙語對照全文" if layout == "bilingual" else "純中文全文翻譯"
            out_path = self._ask_save_path(f"{stem}_{suffix}.pdf", ("PDF 文件 (*.pdf)",))
            if not out_path:
                return {"ok": False, "cancelled": True}
            if not out_path.lower().endswith(".pdf"):
                out_path += ".pdf"
            html_doc = pdf_engine.build_translation_pdf_html(sentences, source_filename, layout=layout)
            saved = pdf_engine.export_html_to_pdf(html_doc, out_path)
            return {"ok": True, "path": saved}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def export_vocab_csv(self, vocab_list: List[Dict[str, Any]]) -> Dict[str, Any]:
        try:
            out_path = self._ask_save_path("文學單字片語表.csv", ("CSV 試算表 (*.csv)",))
            if not out_path:
                return {"ok": False, "cancelled": True}
            if not out_path.lower().endswith(".csv"):
                out_path += ".csv"
            with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
                writer = csv.writer(f)
                writer.writerow(["單字 / 片語", "詞性", "核心釋義", "語境含義", "程度標記"])
                for item in vocab_list or []:
                    writer.writerow(
                        [
                            item.get("word", ""),
                            item.get("pos", ""),
                            item.get("meaning", ""),
                            item.get("context_meaning", ""),
                            item.get("level", ""),
                        ]
                    )
            return {"ok": True, "path": out_path}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}


def main() -> None:
    api = TranslatorAPI()
    window = webview.create_window(
        title="My Translator — 個人安全桌面文本翻譯器",
        url=UI_INDEX,
        js_api=api,
        width=1320,
        height=880,
        min_size=(920, 640),
    )
    api.bind_window(window)
    webview.start(debug=False)


if __name__ == "__main__":
    main()
