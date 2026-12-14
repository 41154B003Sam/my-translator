# My Translator — 雙模式文學與學術 Paper AI 翻譯閱讀器

這是一款基於 **Python (`pywebview` + `PyMuPDF`)** 與 **Gemini API** 打造的 Windows 本地端桌面雙語閱讀與翻譯工具，兼顧「外語文學精讀」與「學術 Paper 雙欄論文閱讀」需求，無須安裝瀏覽器外掛，API 金鑰僅保存於本機。

---

## 核心功能

### 1. 文學作品模式
- **多元輸入**：支援純文字貼上，以及單張／多張書頁圖片（PNG / JPG / JPEG / WEBP）點擊上傳、拖曳置入或 `Ctrl+V` 貼上截圖（透過 Gemini `inlineData` 辨識翻譯）。
- **逐句對齊與文化譯註**：左右／上下雙語對照，滑鼠懸停或點擊任一句即同步螢光高亮，保留作者原意與雙關／文化註解（`note`）。
- **單字表與匯出**：自動整理台灣高中程度（含）以上單字與片語（詞性、音標、中文解釋、原文例句），支援一鍵匯出 `.csv`。

### 2. 學術 Paper 模式
- **雙欄 PDF 智慧抽字**：使用 `PyMuPDF` 自動偵測單雙欄排版並依正確閱讀順序抽取文字。
- **分段翻譯與結構化摘要**：自動切分長文並顯示進度，產出「研究問題、核心方法、主要貢獻、實驗結果與限制」摘要。
- **雙 PDF 匯出**：可分別匯出 **① 摘要精讀版 PDF** 與 **② 忠實全文翻譯 PDF**（透過本機 Microsoft Edge 無頭列印生成）。

### 3. 閱讀體驗與版面客製
- **版面排列切換**：一鍵切換「左右並排」與「上下堆疊」。
- **欄寬比例調整**：左右並排時支援 `40:60`、`50:50`、`60:40` 快捷與 `30`～`70` 滑桿微調。
- **字級與主題**：閱讀字體支援 `14px`～`22px` 調整，並提供淺色紙張／深色護眼雙主題切換；所有偏好自動記憶於本機 `config.json`。

---

## 資安與防錯設計

- **金鑰本機隔離**：Gemini API Key 僅儲存於本機 `config.json`，已列入 `.gitignore`，不會上傳至 GitHub 或任何第三方伺服器。
- **防 XSS 渲染**：前端 `ui/app.js` 全程採用純 DOM API 與 `textContent` 渲染（0 筆 `innerHTML`）。
- **防 `RECITATION` 複述保護**：純文字翻譯改由本地切句並編號，僅要求模型回傳譯文後再於本地合併，降低長文觸發版權複述保護機率並明確提示圖片頁數建議。

---

## 快速啟動（Windows）

### 需求環境
- Windows 10 / 11（內建 Microsoft Edge，供 Paper PDF 匯出使用）
- Python 3.10+（建議 3.12）
- 一組 Google AI Studio Gemini API Key

### 啟動步驟
1. 下載本專案（`git clone` 或於 GitHub 點選 `Code → Download ZIP` 解壓縮）：
   ```bash
   git clone https://github.com/41154B003Sam/my-translator.git
   cd my-translator
   ```
2. 雙擊執行 **`start.bat`**（會自動檢查並安裝 `pywebview` 與 `pymupdf`，隨後啟動桌面視窗）。
   - 或手動於終端機執行：
     ```bash
     pip install -r requirements.txt
     python app.py
     ```
3. 開啟視窗後，點擊右上角 **「API 設定」** 貼上您的 Gemini API Key，接著按 **「更新模型」** 選擇模型即可開始使用。

---

## 檔案結構

| 檔案 / 資料夾 | 說明 |
| --- | --- |
| `app.py` | `pywebview` 主程式與前後端 API 橋接（含本機設定讀寫） |
| `gemini_client.py` | Gemini REST API 呼叫、模型清單排序、本地切句與 `RECITATION` 偵測 |
| `pdf_engine.py` | `PyMuPDF` 雙欄 PDF 抽字與 Edge 無頭 PDF 匯出引擎 |
| `ui/` | 前端介面（`index.html`、`style.css`、`app.js`） |
| `requirements.txt` | Python 相依套件清單（`pywebview`、`pymupdf`） |
| `start.bat` | Windows 一鍵檢查套件並啟動腳本 |
| `BLUEPRINT.md` | 系統設計藍圖與架構規格 |
