# 個人安全桌面文本翻譯器（My Translator）開發藍圖

本文件為完整實作規格書，目標是讓執行模型一次看懂架構、資料格式、UI 互動與資安紅線，避免來回溝通消耗 Token。

---

## 1. 專案目標與核心原則

1. **隱私與資安優先**：取代權限過大的瀏覽器翻譯外掛，打造獨立 **Windows 桌面應用程式**。只有使用者主動輸入或選取的檔案才會被送往 Google 官方 Gemini REST API，不經過任何第三方中繼伺服器。
2. **無硬編碼金鑰**：API Key 僅保存在本機使用者設定檔（`config.json`，需列入 `.gitignore`），程式內不得寫死任何金鑰。
3. **非主動不請求**：開啟程式、切換模式或切換深淺色主題時**絕不自動呼叫 API**，只有使用者主動點擊翻譯／摘要／更新模型清單按鈕時才發送請求。
4. **純文字安全渲染**：前端顯示所有原文、譯文、單字、譯註時，**一律使用 `textContent` 與 `document.createElement`**，禁止對動態文字使用 `innerHTML`，杜絕 XSS 注入。

---

## 2. 技術選型與資料夾結構

採用 **「Python 桌面外殼＋PDF 解析引擎」＋「純原生 HTML/CSS/JS 內嵌介面」**：
* 不使用 npm、React、Vite 等前端建置工具。
* 依賴套件僅保持極簡（`requirements.txt`）：
  * `pywebview`：提供無網址列的獨立桌面視窗並橋接 Python 與 JS（`window.pywebview.api`）。
  * `pymupdf`（`import fitz`）：精準抽取單欄／雙欄學術 Paper PDF 的文字閱讀順序。
* **雙份 PDF 匯出機制**：由 Python 產生乾淨的繁體中文列印用 HTML 暫存檔，呼叫 Windows 內建 Microsoft Edge 無頭模式（`msedge.exe --headless --print-to-pdf=...`）輸出標準 A4 PDF 到使用者指定路徑（零額外字型或 GTK 相依問題，中文排版穩定）。

預計目錄結構（建立於 `my-translator/`）：
```text
my-translator/
├── app.py               # PyWebView 主程式與 JS-Python 橋接 API
├── pdf_engine.py        # PyMuPDF 雙欄抽字、智慧分段 (Chunking) 與 Edge headless PDF 匯出
├── gemini_client.py     # Gemini REST API 封裝（動態抓模型清單、文學/論文翻譯與摘要）
├── requirements.txt     # pywebview, pymupdf
├── .gitignore           # 忽略 config.json, __pycache__/, *.pyc
├── start.bat            # 一鍵啟動腳本
└── ui/
    ├── index.html       # 主畫面（雙模式切換、左右雙語同步高亮、單字表、設定彈窗）
    ├── style.css        # 淺色護眼紙張風 ⇄ 深色夜間模式（CSS 變數雙色切換）
    └── app.js           # 前端狀態、逐句同步 hover 高亮、進度條與純文字渲染
```

---

## 3. Gemini API 整合規格（`gemini_client.py`）

1. **端點**：使用 Google 官方 `https://generativelanguage.googleapis.com/v1beta`。
2. **動態模型清單（不寫死舊模型）**：
   * 提供 `list_models(api_key)` 呼叫 `GET /models?key=...`，過濾出 `supportedGenerationMethods` 包含 `generateContent` 的文字／多模態生成模型（排除 embedding / imagen 等專用模型）。
   * 排序優先權：優先將最新世代（例如 `gemini-4-*` 如 `gemini-4-carbon`、`gemini-4-neon`、`gemini-4-hydrogen`，以及 `gemini-3.*`）排在前面；同時允許使用者在介面手動輸入自訂模型 ID。
3. **穩健 JSON 解析**：
   * 請求時設定 `generationConfig.responseMimeType = "application/json"`（若特定模型不支援則自動退回純文字提示並剝除 ````json ... ```` 圍欄後擷取 `{ ... }`）。
   * 遇 `429` 或暫時性網路錯誤時提供清楚的繁體中文錯誤訊息，不得靜默失敗。

---

## 4. 雙模式功能與資料結構規格

### 模式 A：📖 文學作品模式（Literature Mode）
* **翻譯風格要求（Prompt 規範）**：
  * 在保留原文語意、語氣與情感張力的前提下，將**道地俚語、雙關語、文化笑話**翻成自然流暢的繁體中文，不必為了表面字對字而翻得生硬。
  * 同時以**「逐句對齊」**保證使用者永遠找得到哪句中文對應哪句原文。
  * 若某一句包含雙關語、文化典故或大幅度意譯，需在該句加上選填欄位 `note` 簡短說明原文梗；一般句子 `note` 留空字串或 `null`。
* **單字與片語表（台灣高中程度（含）以上）**：
  * 從原文挑出屬於**台灣高中英文程度（含）以上**（約大考中心 7000 單字 Level 3～6 及大學詞彙／文學片語，約 CEFR B1+～C2）的重要單詞與片語，排除過於基礎的國小／國中單字。
* **回傳 JSON 結構**：
  ```json
  {
    "sentences": [
      {
        "id": 1,
        "src": "Original sentence.",
        "tgt": "對應的道地繁體中文翻譯。",
        "note": "（選填）雙關或文化譯註，無則為 null"
      }
    ],
    "vocab": [
      {
        "word": "ephemeral",
        "pos": "adj.",
        "meaning": "短暫的、朝生暮死的",
        "context_meaning": "在此句中形容青春記憶轉瞬即逝",
        "level": "高中進階 (Level 5+)"
      }
    ]
  }
  ```

### 模式 B：📄 學術 Paper 模式（Paper Mode）
* **輸入與抽字（`pdf_engine.py`）**：
  * 支援在桌面視窗**拖曳 `.pdf` 檔案**或點擊按鈕開啟檔案選擇視窗。
  * 使用 `PyMuPDF`（`fitz`）依區塊座標排序抽取文字（正確處理雙欄排版 `sort=True` 或分欄排序），過濾空白頁，並在頁面顯示總頁數與預估分段數。
  * **智慧分段（Chunking）**：按段落邊界切成每段約 1,500～2,500 字元（約 800～1,200 字），依序非同步翻譯，**每翻完一段就立即追加顯示在左右對照畫面上，並更新進度條**，避免長論文輸出被截斷或久等無回應。
* **翻譯風格要求（Prompt 規範）**：
  * 忠實精確、不破壞原文專業定義；關鍵學術專有名詞首次出現或重要處保留英文括號對照（例如：`注意力機制（Attention Mechanism）`）。
* **回傳 JSON 結構（單段）**：
  ```json
  {
    "sentences": [
      {
        "id": 1,
        "src": "We propose a novel architecture...",
        "tgt": "我們提出了一種新穎的架構⋯⋯"
      }
    ]
  }
  ```
* **獨立摘要生成與兩份 PDF 匯出**：
  * 提供**「生成論文摘要」**功能（可由全文字數自動送出或分段彙整），產出結構化繁體中文摘要：
    1. 論文基本資訊（標題／推測主題）
    2. 研究問題與動機（Problem & Motivation）
    3. 核心方法與架構（Methodology）
    4. 實驗設定與關鍵結果（Experiments & Key Findings）
    5. 主要貢獻與研究限制（Contributions & Limitations）
  * **兩個獨立匯出按鈕**：
    1. **「匯出 ① 摘要精讀版 PDF」**：只排版上述結構化摘要，讓使用者快速讀懂整篇論文。
    2. **「匯出 ② 忠實全文翻譯 PDF」**：完整排版所有已翻譯段落（可選「純中文全文」或「雙語逐段對照」版型）。

---

## 5. UI／UX 互動規格（`ui/`）

1. **左右雙語逐句對照＋同步螢光高亮**：
   * 左欄顯示原文句子（`<span class="sent" data-sent-id="1">...</span>`），右欄顯示對應譯文句子（同 `data-sent-id="1"`）。
   * **滑鼠互動**：`mouseenter` 左側或右側任一句時，兩側同 `data-sent-id` 的句子**同時劃上高對比螢光底色**；點擊某一句可將另一側平滑捲動置中對齊（`scrollIntoView({ block: 'center', behavior: 'smooth' })`）。
   * 若該句有 `note`（雙關／譯註），在右欄該句後方顯示一個小徽章（`註`），點擊或 hover 可展開閱讀，不打斷正文流暢度。
2. **雙色主題切換（淺色 ⇄ 深色）**：
   * 右上角提供一鍵切換按鈕：
     * **淺色護眼紙張風**：柔和米白底色（如 `#faf8f5`）、深灰墨字、暖黃螢光高亮（`#fef08a`）。
     * **深色夜間護眼模式**：深藍灰底色（`#0f172a`）、柔白文字、青藍／琥珀微光高亮。
   * 主題選擇存入本機 `config.json`，下次開啟自動記憶。
3. **文學單字表區塊**：
   * 顯示於文學模式畫面下方，支援依程度篩選與**一鍵匯出 CSV**（含 UTF-8 BOM 防 Excel 亂碼）。

---

## 6. 驗收檢查清單（實作完成後必須驗證）

1. Python 語法與相依套件可正常啟動 `pywebview` 視窗，控制台 0 錯誤。
2. 文學模式：輸入含雙關語的英文段落，左右逐句螢光同步正常、雙關句子有 `note` 提示、下方正確列出台灣高中程度（含）以上單字與片語。
3. Paper 模式：匯入雙欄學術 PDF 檔，抽字順序未混欄、分段翻譯即時顯示進度，且能成功輸出「摘要精讀版 PDF」與「忠實全文翻譯 PDF」兩個檔案。
4. 資安檢查：全專案無硬編碼 Key、前端無 `innerHTML` 渲染動態文字、`config.json` 已列入 `.gitignore`。
