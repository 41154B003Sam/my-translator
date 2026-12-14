"""
PDF 處理引擎（PyMuPDF 雙欄抽字、智慧分段 Chunking 與 Edge Headless PDF 匯出）
"""

from __future__ import annotations

import html
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime
from typing import Any, Dict, List, Tuple

import pymupdf


def _clean_block_text(raw: str) -> str:
    """清理區塊內硬換行與連字號斷字（例如 'transfor-\\nmer' -> 'transformer'）。"""
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    # 修正英文行尾連字號斷詞
    text = re.sub(r"([A-Za-z])-\n([A-Za-z])", r"\1\2", text)
    # 同一段落區塊內的單換行合併為空白
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    return " ".join(lines)


def _extract_page_paragraphs(page: pymupdf.Page) -> List[str]:
    """
    從單一 PDF 頁面依正確閱讀順序抽取段落文字：
    - 自動偵測雙欄學術論文版面（左欄由上到下 -> 右欄由上到下）
    - 保留跨欄標題／摘要（位於雙欄上方或下方）的正確順序
    - 過濾極端頁首／頁尾純頁碼雜訊
    """
    rect = page.rect
    page_w = rect.width or 1.0
    page_h = rect.height or 1.0
    mid_x = page_w / 2.0

    raw_blocks = page.get_text("blocks")
    text_blocks: List[Tuple[float, float, float, float, str]] = []

    for b in raw_blocks:
        # b = (x0, y0, x1, y1, text, block_no, block_type)
        if len(b) < 7 or b[6] != 0:
            continue
        x0, y0, x1, y1, raw_text = b[0], b[1], b[2], b[3], b[4]
        cleaned = _clean_block_text(raw_text)
        if not cleaned:
            continue

        # 過濾純頁碼（位於頁面最上方 6% 或最下方 6%）
        if (y1 < page_h * 0.06 or y0 > page_h * 0.94) and re.fullmatch(r"[\d\s\-–—|/]+", cleaned):
            continue

        text_blocks.append((x0, y0, x1, y1, cleaned))

    if not text_blocks:
        return []

    left_col = []
    right_col = []
    full_width = []

    for blk in text_blocks:
        x0, y0, x1, y1, _ = blk
        width = x1 - x0
        if width > page_w * 0.56 and x0 < mid_x - 15 and x1 > mid_x + 15:
            full_width.append(blk)
        elif x1 <= mid_x + 24:
            left_col.append(blk)
        elif x0 >= mid_x - 24:
            right_col.append(blk)
        else:
            full_width.append(blk)

    # 判定是否為雙欄排版（左右兩欄各有至少 2 個文字區塊）
    if len(left_col) >= 2 and len(right_col) >= 2:
        col_top_y = min(b[1] for b in left_col + right_col)
        col_bottom_y = max(b[3] for b in left_col + right_col)

        top_full = sorted([b for b in full_width if b[1] < col_top_y + 10], key=lambda b: (b[1], b[0]))
        mid_full = sorted(
            [b for b in full_width if col_top_y + 10 <= b[1] <= col_bottom_y - 10],
            key=lambda b: (b[1], b[0]),
        )
        bottom_full = sorted([b for b in full_width if b[1] > col_bottom_y - 10], key=lambda b: (b[1], b[0]))

        left_sorted = sorted(left_col, key=lambda b: (b[1], b[0]))
        right_sorted = sorted(right_col, key=lambda b: (b[1], b[0]))

        ordered = top_full + left_sorted + right_sorted + mid_full + bottom_full
    else:
        ordered = sorted(text_blocks, key=lambda b: (round(b[1], 1), b[0]))

    return [b[4] for b in ordered]


def chunk_text(full_text: str, target_chars: int = 1900, max_chars: int = 2500) -> List[str]:
    """
    依段落邊界將長文切分為每段約 1,500～2,500 字元的區塊，避免單次 API 輸出截斷。
    若單一段落超過 max_chars，則依句子邊界進一步切分。
    """
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", full_text or "") if p.strip()]
    if not paragraphs:
        return []

    expanded: List[str] = []
    for para in paragraphs:
        if len(para) <= max_chars:
            expanded.append(para)
        else:
            # 依句子邊界切分過長段落
            sents = re.split(r"(?<=[.!?。！？])\s+", para)
            buf = ""
            for s in sents:
                if buf and len(buf) + len(s) + 1 > max_chars:
                    expanded.append(buf.strip())
                    buf = s
                else:
                    buf = f"{buf} {s}".strip() if buf else s
            if buf:
                expanded.append(buf.strip())

    chunks: List[str] = []
    current: List[str] = []
    current_len = 0

    for para in expanded:
        add_len = len(para) + (2 if current else 0)
        if current and (current_len + add_len > max_chars or (current_len >= target_chars and current_len + add_len > target_chars)):
            chunks.append("\n\n".join(current))
            current = [para]
            current_len = len(para)
        else:
            current.append(para)
            current_len += add_len

    if current:
        chunks.append("\n\n".join(current))

    return chunks


def extract_pdf(file_path: str, display_name: str = "") -> Dict[str, Any]:
    """開啟 PDF 並抽取閱讀順序文字與智慧分段結果。"""
    if not os.path.isfile(file_path):
        raise FileNotFoundError(f"找不到 PDF 檔案：{file_path}")

    doc = pymupdf.open(file_path)
    try:
        page_count = len(doc)
        all_paragraphs: List[str] = []
        non_empty_pages = 0

        for page in doc:
            paras = _extract_page_paragraphs(page)
            if paras:
                non_empty_pages += 1
                all_paragraphs.extend(paras)
    finally:
        doc.close()

    full_text = "\n\n".join(all_paragraphs).strip()
    if not full_text:
        raise ValueError("此 PDF 無法抽出文字（可能是純圖片掃描檔，需先經 OCR 辨識）。")

    chunks = chunk_text(full_text)
    filename = display_name or os.path.basename(file_path)

    return {
        "filename": filename,
        "page_count": page_count,
        "non_empty_pages": non_empty_pages,
        "total_chars": len(full_text),
        "chunk_count": len(chunks),
        "full_text": full_text,
        "chunks": chunks,
    }


def find_edge_executable() -> str:
    """尋找 Windows 系統內建 Microsoft Edge 執行檔，用於無頭 PDF 輸出。"""
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    found = shutil.which("msedge") or shutil.which("chrome")
    if found:
        return found
    raise RuntimeError("找不到 Microsoft Edge 執行檔，無法執行 PDF 匯出。")


def export_html_to_pdf(html_content: str, output_pdf_path: str) -> str:
    """將繁體中文排版 HTML 透過 Edge Headless 轉換為標準 A4 PDF。"""
    edge = find_edge_executable()
    abs_out = os.path.abspath(output_pdf_path)
    os.makedirs(os.path.dirname(abs_out), exist_ok=True)

    fd, temp_html = tempfile.mkstemp(suffix=".html", prefix="my_translator_export_")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(html_content)

        file_url = "file:///" + temp_html.replace("\\", "/")
        cmd = [
            edge,
            "--headless",
            "--disable-gpu",
            "--no-sandbox",
            "--print-to-pdf-no-header",
            f"--print-to-pdf={abs_out}",
            file_url,
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if not os.path.isfile(abs_out) or os.path.getsize(abs_out) == 0:
            raise RuntimeError(f"PDF 匯出失敗（Edge 回傳碼 {res.returncode}）：{res.stderr[:300]}")
        return abs_out
    finally:
        if os.path.exists(temp_html):
            try:
                os.remove(temp_html)
            except OSError:
                pass


def _pdf_base_css() -> str:
    return """
    @page { size: A4; margin: 18mm 16mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Microsoft JhengHei", "Noto Sans TC", "PingFang TC", sans-serif;
      color: #1e293b;
      line-height: 1.75;
      font-size: 11pt;
      margin: 0;
    }
    .doc-header {
      border-bottom: 2px solid #2563eb;
      padding-bottom: 10px;
      margin-bottom: 18px;
    }
    .doc-tag {
      display: inline-block;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-size: 9pt;
      font-weight: 700;
      padding: 2px 10px;
      border-radius: 999px;
      margin-bottom: 6px;
    }
    h1 {
      font-size: 17pt;
      margin: 4px 0 6px;
      color: #0f172a;
      line-height: 1.35;
    }
    .meta {
      font-size: 9pt;
      color: #64748b;
    }
    .section {
      margin-bottom: 16px;
      page-break-inside: avoid;
    }
    .section h2 {
      font-size: 12.5pt;
      color: #1e40af;
      border-left: 4px solid #2563eb;
      padding-left: 8px;
      margin: 0 0 6px;
    }
    .section p {
      margin: 0;
      white-space: pre-wrap;
      text-align: justify;
    }
    .takeaways {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 10px 14px;
    }
    .takeaways ul {
      margin: 6px 0 0;
      padding-left: 18px;
    }
    .takeaways li {
      margin-bottom: 4px;
    }
    .bilingual-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
      padding: 8px 0;
      border-bottom: 1px solid #e2e8f0;
      page-break-inside: avoid;
    }
    .col-src {
      font-size: 9.8pt;
      color: #475569;
      line-height: 1.6;
    }
    .col-tgt {
      font-size: 10.5pt;
      color: #0f172a;
      line-height: 1.7;
    }
    .zh-paragraph {
      margin: 0 0 10px;
      text-align: justify;
    }
    """


def build_summary_pdf_html(summary: Dict[str, Any], source_filename: str = "") -> str:
    """建立「① 摘要精讀版 PDF」的 HTML（所有文字經 html.escape 防止注入）。"""
    esc = html.escape
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
    title = esc(str(summary.get("title") or source_filename or "學術論文精讀摘要"))
    topic = esc(str(summary.get("topic") or ""))
    problem = esc(str(summary.get("problem_and_motivation") or ""))
    method = esc(str(summary.get("methodology") or ""))
    exp = esc(str(summary.get("experiments_and_findings") or ""))
    contrib = esc(str(summary.get("contributions_and_limitations") or ""))
    takeaways = [esc(str(t)) for t in (summary.get("key_takeaways") or []) if str(t).strip()]

    takeaways_html = ""
    if takeaways:
        items = "".join(f"<li>{t}</li>" for t in takeaways)
        takeaways_html = f"""
        <div class="section takeaways">
          <h2>核心重點速覽（Key Takeaways）</h2>
          <ul>{items}</ul>
        </div>"""

    return f"""<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>{title} - 摘要精讀版</title>
  <style>{_pdf_base_css()}</style>
</head>
<body>
  <div class="doc-header">
    <div class="doc-tag">📄 論文摘要精讀版</div>
    <h1>{title}</h1>
    <div class="meta">來源檔案：{esc(source_filename or "未指定")} ｜ 匯出時間：{now_str}</div>
  </div>
  {takeaways_html}
  <div class="section">
    <h2>1. 研究領域與核心主題</h2>
    <p>{topic}</p>
  </div>
  <div class="section">
    <h2>2. 研究問題與動機（Problem &amp; Motivation）</h2>
    <p>{problem}</p>
  </div>
  <div class="section">
    <h2>3. 核心方法與架構（Methodology）</h2>
    <p>{method}</p>
  </div>
  <div class="section">
    <h2>4. 實驗設定與關鍵結果（Experiments &amp; Key Findings）</h2>
    <p>{exp}</p>
  </div>
  <div class="section">
    <h2>5. 主要貢獻與研究限制（Contributions &amp; Limitations）</h2>
    <p>{contrib}</p>
  </div>
</body>
</html>"""


def build_translation_pdf_html(
    sentences: List[Dict[str, Any]],
    source_filename: str = "",
    layout: str = "bilingual",
) -> str:
    """建立「② 忠實全文翻譯 PDF」的 HTML（支援 bilingual 雙語對照 / zh_only 純中文全文）。"""
    esc = html.escape
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
    mode_label = "雙語逐句對照版" if layout == "bilingual" else "純中文全文翻譯版"

    body_parts: List[str] = []
    if layout == "bilingual":
        for s in sentences:
            src = esc(str(s.get("src") or ""))
            tgt = esc(str(s.get("tgt") or ""))
            body_parts.append(
                f'<div class="bilingual-row"><div class="col-src">{src}</div><div class="col-tgt">{tgt}</div></div>'
            )
    else:
        # 每 4 句自然合為一段，閱讀更流暢
        buf: List[str] = []
        for s in sentences:
            tgt = esc(str(s.get("tgt") or "").strip())
            if tgt:
                buf.append(tgt)
            if len(buf) >= 4:
                body_parts.append(f'<p class="zh-paragraph">{" ".join(buf)}</p>')
                buf = []
        if buf:
            body_parts.append(f'<p class="zh-paragraph">{" ".join(buf)}</p>')

    return f"""<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>{esc(source_filename or "論文全文翻譯")} - {mode_label}</title>
  <style>{_pdf_base_css()}</style>
</head>
<body>
  <div class="doc-header">
    <div class="doc-tag">📖 忠實全文翻譯（{mode_label}）</div>
    <h1>{esc(source_filename or "論文全文翻譯")}</h1>
    <div class="meta">共 {len(sentences)} 句 ｜ 匯出時間：{now_str}</div>
  </div>
  {"".join(body_parts)}
</body>
</html>"""
