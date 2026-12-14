/**
 * My Translator 前端控制腳本
 * 資安紅線：所有動態內容（原文、譯文、譯註、單字表、摘要、檔名）
 * 一律透過 document.createElement + textContent 純文字渲染，確保完全防範 XSS。
 */

(function () {
  "use strict";

  // 狀態集中管理
  const state = {
    mode: "lit",
    theme: "light",
    layoutMode: "split",
    splitRatio: 50,
    fontSize: 16,
    hasApiKey: false,
    apiKeyMasked: "",
    selectedModel: "",
    litSentences: [],
    litVocab: [],
    litImages: [],
    paperFilename: "",
    paperFullText: "",
    paperChunks: [],
    paperSentences: [],
    paperSummary: null,
    paperTranslating: false,
    paperStopRequested: false,
  };

  // DOM 參照
  const tabLit = document.getElementById("tab-lit");
  const tabPaper = document.getElementById("tab-paper");
  const viewLit = document.getElementById("view-lit");
  const viewPaper = document.getElementById("view-paper");
  const modelSelect = document.getElementById("model-select");
  const modelCustom = document.getElementById("model-custom");
  const btnRefreshModels = document.getElementById("btn-refresh-models");
  const btnApiSettings = document.getElementById("btn-api-settings");
  const btnThemeToggle = document.getElementById("btn-theme-toggle");
  const statusBar = document.getElementById("status-bar");

  // 版面配置控制列 DOM
  const btnLayoutToggle = document.getElementById("btn-layout-toggle");
  const splitRatioControls = document.getElementById("split-ratio-controls");
  const ratioPresetBtns = document.querySelectorAll(".ratio-preset");
  const splitRatioSlider = document.getElementById("split-ratio-slider");
  const splitRatioLabel = document.getElementById("split-ratio-label");
  const btnFontDec = document.getElementById("btn-font-dec");
  const btnFontInc = document.getElementById("btn-font-inc");
  const fontSizeLabel = document.getElementById("font-size-label");

  // 文學模式 DOM
  const litInput = document.getElementById("lit-input");
  const litImgCount = document.getElementById("lit-img-count");
  const btnLitPickImg = document.getElementById("btn-lit-pick-img");
  const litImgDropzone = document.getElementById("lit-img-dropzone");
  const litImgPreview = document.getElementById("lit-img-preview");
  const btnLitClear = document.getElementById("btn-lit-clear");
  const btnLitTranslate = document.getElementById("btn-lit-translate");
  const litSrcPane = document.getElementById("lit-src-pane");
  const litTgtPane = document.getElementById("lit-tgt-pane");
  const litSentCount = document.getElementById("lit-sent-count");
  const litUsageMeta = document.getElementById("lit-usage-meta");
  const vocabCount = document.getElementById("vocab-count");
  const vocabLevelFilter = document.getElementById("vocab-level-filter");
  const vocabTbody = document.getElementById("vocab-tbody");
  const btnExportVocab = document.getElementById("btn-export-vocab");

  // Paper 模式 DOM
  const pdfDropzone = document.getElementById("pdf-dropzone");
  const btnPickPdf = document.getElementById("btn-pick-pdf");
  const pdfInfoBar = document.getElementById("pdf-info-bar");
  const pdfFilenameEl = document.getElementById("pdf-filename");
  const pdfStatsEl = document.getElementById("pdf-stats");
  const btnPaperTranslate = document.getElementById("btn-paper-translate");
  const btnPaperStop = document.getElementById("btn-paper-stop");
  const btnPaperSummarize = document.getElementById("btn-paper-summarize");
  const paperProgressWrap = document.getElementById("paper-progress-wrap");
  const paperProgressText = document.getElementById("paper-progress-text");
  const paperProgressPct = document.getElementById("paper-progress-pct");
  const paperProgressFill = document.getElementById("paper-progress-fill");
  const btnExportSummaryPdf = document.getElementById("btn-export-summary-pdf");
  const btnExportTransPdf = document.getElementById("btn-export-trans-pdf");
  const transPdfLayout = document.getElementById("translation-pdf-layout");
  const paperSummaryPanel = document.getElementById("paper-summary-panel");
  const paperSummaryBody = document.getElementById("paper-summary-body");
  const btnToggleSummary = document.getElementById("btn-toggle-summary");
  const paperSrcPane = document.getElementById("paper-src-pane");
  const paperTgtPane = document.getElementById("paper-tgt-pane");
  const paperSentCount = document.getElementById("paper-sent-count");
  const paperUsageMeta = document.getElementById("paper-usage-meta");

  // API Key 彈窗 DOM
  const apiModal = document.getElementById("api-modal");
  const apiKeyStatus = document.getElementById("api-key-status");
  const apiKeyInput = document.getElementById("api-key-input");
  const btnSaveKey = document.getElementById("btn-save-key");
  const btnClearKey = document.getElementById("btn-clear-key");

  function getPyApi() {
    return window.pywebview && window.pywebview.api ? window.pywebview.api : null;
  }

  function showStatus(message, kind) {
    if (!message) {
      statusBar.textContent = "";
      statusBar.className = "status-bar hidden";
      return;
    }
    statusBar.textContent = message;
    statusBar.className = "status-bar " + (kind || "is-info");
  }

  function getActiveModel() {
    const custom = modelCustom.value.trim();
    if (custom) return custom;
    return modelSelect.value.trim();
  }

  function applyTheme(theme) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    btnThemeToggle.textContent = state.theme === "dark" ? "☀️ 淺色" : "🌙 深色";
  }

  function applyLayoutPrefs(layoutMode, splitRatio, fontSize) {
    const mode = layoutMode === "stacked" ? "stacked" : "split";
    const ratio = Math.max(30, Math.min(70, parseInt(splitRatio, 10) || 50));
    const size = Math.max(14, Math.min(22, parseInt(fontSize, 10) || 16));

    state.layoutMode = mode;
    state.splitRatio = ratio;
    state.fontSize = size;

    document.documentElement.setAttribute("data-layout", mode);
    document.documentElement.style.setProperty("--left-col-fr", `${ratio}fr`);
    document.documentElement.style.setProperty("--right-col-fr", `${100 - ratio}fr`);
    document.documentElement.style.setProperty("--reader-font-size", `${size}px`);

    const isStacked = mode === "stacked";
    btnLayoutToggle.textContent = isStacked ? "☰ 上下堆疊" : "◫ 左右並排";
    btnLayoutToggle.setAttribute("aria-pressed", String(isStacked));
    splitRatioControls.classList.toggle("is-disabled", isStacked);

    splitRatioSlider.value = String(ratio);
    splitRatioLabel.textContent = `${ratio}:${100 - ratio}`;
    ratioPresetBtns.forEach((btn) => {
      btn.classList.toggle("active", parseInt(btn.dataset.ratio, 10) === ratio);
    });

    fontSizeLabel.textContent = `${size}px`;
    btnFontDec.disabled = size <= 14;
    btnFontInc.disabled = size >= 22;
  }

  async function persistUiPrefs() {
    const api = getPyApi();
    if (!api) return;
    await api.save_ui_prefs({
      layout_mode: state.layoutMode,
      split_ratio: state.splitRatio,
      font_size: state.fontSize,
      theme: state.theme,
    });
  }

  function switchMode(mode) {
    state.mode = mode === "paper" ? "paper" : "lit";
    const isLit = state.mode === "lit";
    tabLit.classList.toggle("active", isLit);
    tabPaper.classList.toggle("active", !isLit);
    tabLit.setAttribute("aria-selected", String(isLit));
    tabPaper.setAttribute("aria-selected", String(!isLit));
    viewLit.classList.toggle("hidden", !isLit);
    viewPaper.classList.toggle("hidden", isLit);
  }

  function updateApiKeyBadge() {
    if (state.hasApiKey) {
      apiKeyStatus.textContent = "已設定（" + state.apiKeyMasked + "）";
      btnApiSettings.textContent = "🔑 API 已設定";
    } else {
      apiKeyStatus.textContent = "尚未設定";
      btnApiSettings.textContent = "🔑 API 設定（未填）";
    }
  }

  function populateModelOptions(models, preferredId) {
    modelSelect.replaceChildren();
    if (!models || models.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "（請點右側「更新模型」或直接輸入自訂 ID）";
      modelSelect.appendChild(opt);
      return;
    }

    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.display_name && m.display_name !== m.id
        ? `${m.id} — ${m.display_name}`
        : m.id;
      modelSelect.appendChild(opt);
    }

    if (preferredId && models.some((m) => m.id === preferredId)) {
      modelSelect.value = preferredId;
    } else {
      modelSelect.value = models[0].id;
    }
  }

  function setEmptyPane(paneEl, message) {
    const div = document.createElement("div");
    div.className = "empty-placeholder";
    div.textContent = message;
    paneEl.replaceChildren(div);
  }

  /**
   * 綁定左右雙欄逐句同步螢光高亮與點擊捲動對齊
   */
  function attachHoverSync(srcPane, tgtPane) {
    function setHover(sentId, active) {
      if (!sentId) return;
      const selector = `.sent[data-sent-id="${CSS.escape(String(sentId))}"]`;
      srcPane.querySelectorAll(selector).forEach((el) => el.classList.toggle("is-hovered", active));
      tgtPane.querySelectorAll(selector).forEach((el) => el.classList.toggle("is-hovered", active));
    }

    function flashOpposite(sentId, oppositePane) {
      if (!sentId) return;
      const selector = `.sent[data-sent-id="${CSS.escape(String(sentId))}"]`;
      const target = oppositePane.querySelector(selector);
      if (target) {
        target.scrollIntoView({ block: "center", behavior: "smooth" });
        target.classList.add("is-focused");
        setTimeout(() => target.classList.remove("is-focused"), 900);
      }
    }

    function wirePane(pane, opposite) {
      pane.addEventListener("mouseover", (e) => {
        const sent = e.target.closest(".sent");
        if (sent) setHover(sent.dataset.sentId, true);
      });
      pane.addEventListener("mouseout", (e) => {
        const sent = e.target.closest(".sent");
        if (sent) setHover(sent.dataset.sentId, false);
      });
      pane.addEventListener("click", (e) => {
        const sent = e.target.closest(".sent");
        if (sent) flashOpposite(sent.dataset.sentId, opposite);
      });
    }

    wirePane(srcPane, tgtPane);
    wirePane(tgtPane, srcPane);
  }

  /**
   * 將句陣列以純文字安全追加或渲染到左右兩欄
   */
  function appendSentencesToPanes(sentences, srcPane, tgtPane, replaceAll, showNotes) {
    if (replaceAll) {
      srcPane.replaceChildren();
      tgtPane.replaceChildren();
    } else {
      // 若原本顯示的是空提示，先清掉
      if (srcPane.querySelector(".empty-placeholder")) srcPane.replaceChildren();
      if (tgtPane.querySelector(".empty-placeholder")) tgtPane.replaceChildren();
    }

    if (!sentences || sentences.length === 0) {
      if (replaceAll) {
        setEmptyPane(srcPane, "尚無原文內容。");
        setEmptyPane(tgtPane, "尚無翻譯內容。");
      }
      return;
    }

    const srcFrag = document.createDocumentFragment();
    const tgtFrag = document.createDocumentFragment();

    for (const item of sentences) {
      const idStr = String(item.id);

      // 左側原文句
      const srcSpan = document.createElement("span");
      srcSpan.className = "sent";
      srcSpan.dataset.sentId = idStr;
      srcSpan.textContent = item.src || "";
      srcFrag.appendChild(srcSpan);
      srcFrag.appendChild(document.createTextNode(" "));

      // 右側譯文句（＋選填雙關／文化譯註）
      const tgtWrap = document.createElement("span");
      tgtWrap.className = "sent-wrap";

      const tgtSpan = document.createElement("span");
      tgtSpan.className = "sent";
      tgtSpan.dataset.sentId = idStr;
      tgtSpan.textContent = item.tgt || "";
      tgtWrap.appendChild(tgtSpan);

      if (showNotes && item.note) {
        const noteBtn = document.createElement("button");
        noteBtn.type = "button";
        noteBtn.className = "note-badge";
        noteBtn.textContent = "註";
        noteBtn.title = item.note;
        noteBtn.setAttribute("aria-expanded", "false");

        const noteBox = document.createElement("span");
        noteBox.className = "note-box hidden";
        noteBox.textContent = "譯註：" + item.note;

        noteBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const willShow = noteBox.classList.contains("hidden");
          noteBox.classList.toggle("hidden", !willShow);
          noteBtn.setAttribute("aria-expanded", String(willShow));
        });

        tgtWrap.appendChild(noteBtn);
        tgtWrap.appendChild(noteBox);
      }

      tgtFrag.appendChild(tgtWrap);
      tgtFrag.appendChild(document.createTextNode(" "));
    }

    srcPane.appendChild(srcFrag);
    tgtPane.appendChild(tgtFrag);
  }

  /**
   * 渲染文學單字與片語表（支援依程度篩選）
   */
  function renderVocabTable() {
    const filter = vocabLevelFilter.value;
    const filtered = state.litVocab.filter((item) => {
      if (filter === "ALL") return true;
      return (item.level || "").includes(filter);
    });

    vocabCount.textContent = `${filtered.length} 項`;
    btnExportVocab.disabled = state.litVocab.length === 0;

    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "muted-meta";
      td.textContent = state.litVocab.length === 0
        ? "翻譯文學文本後，系統會自動列出台灣高中（含）以上單字與片語。"
        : "此程度篩選下沒有符合的單字。";
      tr.appendChild(td);
      vocabTbody.replaceChildren(tr);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      const tr = document.createElement("tr");

      const tdWord = document.createElement("td");
      tdWord.className = "vocab-word";
      tdWord.textContent = item.word || "";

      const tdPos = document.createElement("td");
      tdPos.textContent = item.pos || "";

      const tdMeaning = document.createElement("td");
      tdMeaning.textContent = item.meaning || "";

      const tdCtx = document.createElement("td");
      tdCtx.textContent = item.context_meaning || "";

      const tdLevel = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = item.level || "";
      tdLevel.appendChild(badge);

      tr.append(tdWord, tdPos, tdMeaning, tdCtx, tdLevel);
      frag.appendChild(tr);
    }

    vocabTbody.replaceChildren(frag);
  }

  /**
   * 渲染 Paper 結構化摘要預覽區
   */
  function renderPaperSummary(summary) {
    if (!summary) {
      paperSummaryPanel.classList.add("hidden");
      btnExportSummaryPdf.disabled = true;
      return;
    }

    paperSummaryPanel.classList.remove("hidden");
    paperSummaryBody.classList.remove("hidden");
    btnToggleSummary.textContent = "收合";
    btnExportSummaryPdf.disabled = false;

    const frag = document.createDocumentFragment();

    const sections = [
      ["論文標題與領域定位", `${summary.title || ""}\n${summary.topic || ""}`.trim()],
      ["研究問題與動機（Problem & Motivation）", summary.problem_and_motivation],
      ["核心方法與架構（Methodology）", summary.methodology],
      ["實驗設定與關鍵結果（Experiments & Key Findings）", summary.experiments_and_findings],
      ["主要貢獻與研究限制（Contributions & Limitations）", summary.contributions_and_limitations],
    ];

    if (Array.isArray(summary.key_takeaways) && summary.key_takeaways.length > 0) {
      const box = document.createElement("div");
      box.className = "summary-section";
      const h3 = document.createElement("h3");
      h3.textContent = "核心重點速覽（Key Takeaways）";
      const ul = document.createElement("ul");
      for (const point of summary.key_takeaways) {
        const li = document.createElement("li");
        li.textContent = point;
        ul.appendChild(li);
      }
      box.append(h3, ul);
      frag.appendChild(box);
    }

    for (const [heading, content] of sections) {
      const box = document.createElement("div");
      box.className = "summary-section";
      const h3 = document.createElement("h3");
      h3.textContent = heading;
      const p = document.createElement("p");
      p.textContent = content || "（無內容）";
      box.append(h3, p);
      frag.appendChild(box);
    }

    paperSummaryBody.replaceChildren(frag);
  }

  function applyLoadedPdf(data) {
    state.paperFilename = data.filename || "paper.pdf";
    state.paperFullText = data.full_text || "";
    state.paperChunks = data.chunks || [];
    state.paperSentences = [];
    state.paperSummary = null;

    pdfInfoBar.classList.remove("hidden");
    pdfFilenameEl.textContent = state.paperFilename;
    pdfStatsEl.textContent = `共 ${data.page_count} 頁（有效文字 ${data.non_empty_pages} 頁）｜約 ${data.total_chars.toLocaleString()} 字元｜切分為 ${data.chunk_count} 段`;

    paperProgressWrap.classList.add("hidden");
    paperSentCount.textContent = "0 句";
    paperUsageMeta.textContent = "";
    btnExportTransPdf.disabled = true;
    renderPaperSummary(null);
    setEmptyPane(paperSrcPane, "已載入 PDF，請點擊「開始分段翻譯」或「生成論文摘要」。");
    setEmptyPane(paperTgtPane, "翻譯完成一段後會立即顯示於此。");
    showStatus(`已載入「${state.paperFilename}」（共 ${data.chunk_count} 段），尚未消耗任何 API 額度。`, "is-ok");
  }

  // ==================== 事件處理 ====================

  tabLit.addEventListener("click", () => switchMode("lit"));
  tabPaper.addEventListener("click", () => switchMode("paper"));

  btnThemeToggle.addEventListener("click", async () => {
    const next = state.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    const api = getPyApi();
    if (api) await api.set_theme(next);
  });

  btnLayoutToggle.addEventListener("click", async () => {
    const nextMode = state.layoutMode === "split" ? "stacked" : "split";
    applyLayoutPrefs(nextMode, state.splitRatio, state.fontSize);
    await persistUiPrefs();
  });

  ratioPresetBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const nextRatio = parseInt(btn.dataset.ratio, 10) || 50;
      applyLayoutPrefs(state.layoutMode, nextRatio, state.fontSize);
      await persistUiPrefs();
    });
  });

  splitRatioSlider.addEventListener("input", () => {
    const nextRatio = parseInt(splitRatioSlider.value, 10) || 50;
    applyLayoutPrefs(state.layoutMode, nextRatio, state.fontSize);
  });

  splitRatioSlider.addEventListener("change", async () => {
    await persistUiPrefs();
  });

  btnFontDec.addEventListener("click", async () => {
    if (state.fontSize <= 14) return;
    applyLayoutPrefs(state.layoutMode, state.splitRatio, state.fontSize - 1);
    await persistUiPrefs();
  });

  btnFontInc.addEventListener("click", async () => {
    if (state.fontSize >= 22) return;
    applyLayoutPrefs(state.layoutMode, state.splitRatio, state.fontSize + 1);
    await persistUiPrefs();
  });

  modelSelect.addEventListener("change", async () => {
    modelCustom.value = "";
    const api = getPyApi();
    if (api) await api.save_model(modelSelect.value);
  });

  modelCustom.addEventListener("change", async () => {
    const val = modelCustom.value.trim();
    const api = getPyApi();
    if (api && val) await api.save_model(val);
  });

  btnApiSettings.addEventListener("click", () => {
    apiKeyInput.value = "";
    updateApiKeyBadge();
    apiModal.showModal();
  });

  btnSaveKey.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api) return;
    const val = apiKeyInput.value.trim();
    if (!val) {
      showStatus("請先輸入有效的 Gemini API Key。", "is-err");
      return;
    }
    const res = await api.save_api_key(val);
    if (res && res.ok) {
      state.hasApiKey = res.has_api_key;
      state.apiKeyMasked = res.api_key_masked;
      updateApiKeyBadge();
      apiModal.close();
      showStatus("API Key 已安全保存在本機 config.json。建議點「🔄 更新模型」取得最新可用模型清單。", "is-ok");
    }
  });

  btnClearKey.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api) return;
    const res = await api.save_api_key("");
    if (res && res.ok) {
      state.hasApiKey = false;
      state.apiKeyMasked = "";
      updateApiKeyBadge();
      apiModal.close();
      showStatus("已清除本機儲存的 API Key。", "is-info");
    }
  });

  btnRefreshModels.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api) {
      showStatus("請透過桌面應用程式（python app.py）執行以使用 API 橋接。", "is-err");
      return;
    }
    btnRefreshModels.disabled = true;
    showStatus("正在向 Google API 查詢您的金鑰可用模型清單⋯⋯", "is-info");
    try {
      const res = await api.fetch_models();
      if (!res || !res.ok) {
        showStatus((res && res.error) || "查詢模型清單失敗。", "is-err");
        return;
      }
      populateModelOptions(res.models, getActiveModel() || state.selectedModel);
      const chosen = modelSelect.value;
      if (chosen) {
        state.selectedModel = chosen;
        await api.save_model(chosen);
      }
      showStatus(`已載入 ${res.models.length} 個可用 Gemini 模型（已將最新世代排在最上方）。`, "is-ok");
    } finally {
      btnRefreshModels.disabled = false;
    }
  });

  // 文學模式圖片上傳、拖曳、Ctrl+V 貼上與預覽
  const ALLOWED_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

  function renderLitImagePreviews() {
    const count = state.litImages.length;
    litImgCount.textContent = `${count} 張圖片`;
    litImgCount.classList.toggle("hidden", count === 0);

    if (count === 0) {
      litImgPreview.classList.add("hidden");
      litImgPreview.replaceChildren();
      return;
    }

    litImgPreview.classList.remove("hidden");
    const frag = document.createDocumentFragment();

    state.litImages.forEach((item, index) => {
      const card = document.createElement("div");
      card.className = "lit-thumb";

      const img = document.createElement("img");
      if (typeof item.data_base64 === "string" && item.data_base64.startsWith("data:image/")) {
        img.src = item.data_base64;
      }
      img.alt = item.name || `圖片 ${index + 1}`;

      const nameEl = document.createElement("span");
      nameEl.className = "lit-thumb-name";
      nameEl.textContent = item.name || `圖片 ${index + 1}`;

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "lit-thumb-remove";
      removeBtn.textContent = "×";
      removeBtn.title = "移除這張圖片";
      removeBtn.setAttribute("aria-label", `移除 ${item.name || "圖片"}`);
      removeBtn.addEventListener("click", () => {
        state.litImages.splice(index, 1);
        renderLitImagePreviews();
      });

      card.append(img, nameEl, removeBtn);
      frag.appendChild(card);
    });

    litImgPreview.replaceChildren(frag);
  }

  function addLitImageFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => {
      if (!f) return false;
      if (f.type && ALLOWED_IMAGE_MIME.has(f.type.toLowerCase())) return true;
      const name = (f.name || "").toLowerCase();
      return name.endsWith(".png") || name.endsWith(".jpg") || name.endsWith(".jpeg") || name.endsWith(".webp");
    });

    if (files.length === 0) {
      showStatus("僅支援 PNG、JPG、JPEG 或 WEBP 格式的圖片檔案。", "is-err");
      return;
    }

    let loaded = 0;
    for (const file of files) {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        if (dataUrl.startsWith("data:image/")) {
          const mime = file.type && ALLOWED_IMAGE_MIME.has(file.type.toLowerCase())
            ? file.type.toLowerCase()
            : "image/png";
          state.litImages.push({
            name: file.name || `截圖_${state.litImages.length + 1}.png`,
            mime_type: mime,
            data_base64: dataUrl,
          });
          loaded += 1;
          renderLitImagePreviews();
          if (loaded === files.length) {
            showStatus(`已加入 ${loaded} 張圖片（目前共 ${state.litImages.length} 張），點擊「開始文學翻譯與抽單字」即可辨識翻譯。`, "is-ok");
          }
        }
      };
      reader.readAsDataURL(file);
    }
  }

  async function handlePickLitImages() {
    const api = getPyApi();
    if (!api) {
      showStatus("請透過桌面應用程式啟動以選取本機圖片。", "is-err");
      return;
    }
    const res = await api.pick_literature_images();
    if (res && res.ok && Array.isArray(res.images)) {
      state.litImages.push(...res.images);
      renderLitImagePreviews();
      showStatus(`已載入 ${res.images.length} 張圖片（目前共 ${state.litImages.length} 張）。`, "is-ok");
    } else if (res && !res.cancelled) {
      showStatus(res.error || "選取圖片失敗。", "is-err");
    }
  }

  btnLitPickImg.addEventListener("click", handlePickLitImages);
  litImgDropzone.addEventListener("click", handlePickLitImages);
  litImgDropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handlePickLitImages();
    }
  });
  litImgDropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    litImgDropzone.classList.add("is-dragover");
  });
  litImgDropzone.addEventListener("dragleave", () => {
    litImgDropzone.classList.remove("is-dragover");
  });
  litImgDropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    litImgDropzone.classList.remove("is-dragover");
    if (e.dataTransfer && e.dataTransfer.files) {
      addLitImageFiles(e.dataTransfer.files);
    }
  });

  // 支援在文學模式直接按 Ctrl+V 貼上截圖
  document.addEventListener("paste", (e) => {
    if (state.mode !== "lit") return;
    if (apiModal && apiModal.open) return;
    const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
    const imageFiles = items
      .filter((it) => it.kind === "file" && it.type && it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (imageFiles.length > 0) {
      e.preventDefault();
      addLitImageFiles(imageFiles);
    }
  });

  // 文學模式翻譯
  btnLitClear.addEventListener("click", () => {
    litInput.value = "";
    state.litSentences = [];
    state.litVocab = [];
    state.litImages = [];
    renderLitImagePreviews();
    litSentCount.textContent = "0 句";
    litUsageMeta.textContent = "";
    setEmptyPane(litSrcPane, "貼上原文或上傳書頁圖片，再點擊「開始文學翻譯與抽單字」。");
    setEmptyPane(litTgtPane, "譯文與雙關譯註會顯示於此。");
    renderVocabTable();
    showStatus("");
  });

  btnLitTranslate.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api) {
      showStatus("請透過桌面應用程式啟動以使用翻譯功能。", "is-err");
      return;
    }
    const text = litInput.value.trim();
    if (!text && state.litImages.length === 0) {
      showStatus("請先貼上文學段落或上傳至少一張圖片。", "is-err");
      return;
    }
    const model = getActiveModel();
    if (!model) {
      showStatus("請先點擊「🔄 更新模型」選擇模型，或在上方輸入模型 ID。", "is-err");
      return;
    }

    btnLitTranslate.disabled = true;
    const imgHint = state.litImages.length ? `（含 ${state.litImages.length} 張圖片辨識）` : "";
    showStatus(`正在使用 ${model} 進行文學翻譯${imgHint}與高中以上單字分析⋯⋯`, "is-info");
    try {
      const res = await api.translate_literature(text, model, state.litImages);
      if (!res || !res.ok) {
        showStatus((res && res.error) || "翻譯失敗。", "is-err");
        return;
      }
      state.litSentences = res.sentences || [];
      state.litVocab = res.vocab || [];
      litSentCount.textContent = `${state.litSentences.length} 句`;
      const totalTokens = (res.usage && res.usage.totalTokenCount) || 0;
      litUsageMeta.textContent = totalTokens ? `Token：${totalTokens.toLocaleString()}` : "";

      appendSentencesToPanes(state.litSentences, litSrcPane, litTgtPane, true, true);
      renderVocabTable();
      showStatus(`文學翻譯完成！共對齊 ${state.litSentences.length} 句、整理 ${state.litVocab.length} 個高中（含）以上單字與片語。`, "is-ok");
    } finally {
      btnLitTranslate.disabled = false;
    }
  });

  vocabLevelFilter.addEventListener("change", renderVocabTable);

  btnExportVocab.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api || state.litVocab.length === 0) return;
    const res = await api.export_vocab_csv(state.litVocab);
    if (res && res.ok) {
      showStatus(`單字表 CSV 已儲存至：${res.path}`, "is-ok");
    } else if (res && !res.cancelled) {
      showStatus(res.error || "匯出 CSV 失敗。", "is-err");
    }
  });

  // Paper 模式：選檔與拖曳 PDF
  async function handlePickPdf() {
    const api = getPyApi();
    if (!api) {
      showStatus("請透過桌面應用程式啟動以讀取本機 PDF。", "is-err");
      return;
    }
    const res = await api.pick_and_load_pdf();
    if (res && res.ok) {
      applyLoadedPdf(res);
    } else if (res && !res.cancelled) {
      showStatus(res.error || "讀取 PDF 失敗。", "is-err");
    }
  }

  btnPickPdf.addEventListener("click", (e) => {
    e.stopPropagation();
    handlePickPdf();
  });

  pdfDropzone.addEventListener("click", handlePickPdf);
  pdfDropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handlePickPdf();
    }
  });

  pdfDropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    pdfDropzone.classList.add("is-dragover");
  });

  pdfDropzone.addEventListener("dragleave", () => {
    pdfDropzone.classList.remove("is-dragover");
  });

  pdfDropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    pdfDropzone.classList.remove("is-dragover");
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      showStatus("請拖曳副檔名為 .pdf 的論文檔案。", "is-err");
      return;
    }
    const api = getPyApi();
    if (!api) return;

    showStatus(`正在本機解析「${file.name}」⋯⋯`, "is-info");
    const reader = new FileReader();
    reader.onload = async () => {
      const res = await api.load_pdf_base64(file.name, String(reader.result || ""));
      if (res && res.ok) {
        applyLoadedPdf(res);
      } else {
        showStatus((res && res.error) || "解析拖曳的 PDF 失敗。", "is-err");
      }
    };
    reader.readAsDataURL(file);
  });

  // Paper 分段翻譯
  btnPaperTranslate.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api) return;
    if (state.paperChunks.length === 0) {
      showStatus("請先匯入 .pdf 論文檔案。", "is-err");
      return;
    }
    const model = getActiveModel();
    if (!model) {
      showStatus("請先點擊「🔄 更新模型」選擇模型，或在上方輸入模型 ID。", "is-err");
      return;
    }

    state.paperTranslating = true;
    state.paperStopRequested = false;
    state.paperSentences = [];
    paperSrcPane.replaceChildren();
    paperTgtPane.replaceChildren();
    btnPaperTranslate.disabled = true;
    btnPaperStop.classList.remove("hidden");
    btnExportTransPdf.disabled = true;
    paperProgressWrap.classList.remove("hidden");

    const total = state.paperChunks.length;
    let totalTokens = 0;
    let nextId = 1;

    try {
      for (let i = 0; i < total; i++) {
        if (state.paperStopRequested) {
          showStatus(`已手動停止分段翻譯（已完成 ${i} / ${total} 段）。`, "is-info");
          break;
        }
        const pctBefore = Math.round((i / total) * 100);
        paperProgressText.textContent = `正在翻譯第 ${i + 1} / ${total} 段（模型：${model}）⋯⋯`;
        paperProgressPct.textContent = `${pctBefore}%`;
        paperProgressFill.style.width = `${pctBefore}%`;

        const res = await api.translate_paper_chunk(state.paperChunks[i], nextId, model);
        if (!res || !res.ok) {
          showStatus(`第 ${i + 1} 段翻譯失敗：${(res && res.error) || "未知錯誤"}`, "is-err");
          break;
        }

        const chunkSents = res.sentences || [];
        if (chunkSents.length > 0) {
          state.paperSentences.push(...chunkSents);
          nextId = chunkSents[chunkSents.length - 1].id + 1;
          appendSentencesToPanes(chunkSents, paperSrcPane, paperTgtPane, false, false);
          paperSentCount.textContent = `${state.paperSentences.length} 句`;
          btnExportTransPdf.disabled = false;
        }

        totalTokens += (res.usage && res.usage.totalTokenCount) || 0;
        paperUsageMeta.textContent = totalTokens ? `累計 Token：${totalTokens.toLocaleString()}` : "";

        const pctAfter = Math.round(((i + 1) / total) * 100);
        paperProgressPct.textContent = `${pctAfter}%`;
        paperProgressFill.style.width = `${pctAfter}%`;
        paperProgressText.textContent = `已完成 ${i + 1} / ${total} 段`;
      }

      if (!state.paperStopRequested && state.paperSentences.length > 0) {
        showStatus(`論文全文分段翻譯完成！共對齊 ${state.paperSentences.length} 句，現在可匯出「② 忠實全文翻譯 PDF」。`, "is-ok");
      }
    } finally {
      state.paperTranslating = false;
      btnPaperTranslate.disabled = false;
      btnPaperStop.classList.add("hidden");
    }
  });

  btnPaperStop.addEventListener("click", () => {
    state.paperStopRequested = true;
    paperProgressText.textContent = "正在等待目前段落完成後停止⋯⋯";
  });

  // Paper 摘要生成
  btnPaperSummarize.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api) return;
    if (!state.paperFullText) {
      showStatus("請先匯入 .pdf 論文檔案。", "is-err");
      return;
    }
    const model = getActiveModel();
    if (!model) {
      showStatus("請先點擊「🔄 更新模型」選擇模型，或在上方輸入模型 ID。", "is-err");
      return;
    }

    btnPaperSummarize.disabled = true;
    showStatus(`正在使用 ${model} 生成論文結構化精讀摘要⋯⋯`, "is-info");
    try {
      const res = await api.summarize_paper(state.paperFullText, model);
      if (!res || !res.ok) {
        showStatus((res && res.error) || "生成摘要失敗。", "is-err");
        return;
      }
      state.paperSummary = res.summary;
      renderPaperSummary(state.paperSummary);
      showStatus("論文摘要生成完成！現在可點擊「匯出 ① 摘要精讀版 PDF」。", "is-ok");
    } finally {
      btnPaperSummarize.disabled = false;
    }
  });

  btnToggleSummary.addEventListener("click", () => {
    const collapsed = paperSummaryBody.classList.toggle("hidden");
    btnToggleSummary.textContent = collapsed ? "展開" : "收合";
  });

  // 匯出 ① 摘要精讀版 PDF
  btnExportSummaryPdf.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api || !state.paperSummary) return;
    btnExportSummaryPdf.disabled = true;
    showStatus("正在透過 Edge 排版輸出「① 摘要精讀版 PDF」⋯⋯", "is-info");
    try {
      const res = await api.export_summary_pdf(state.paperSummary, state.paperFilename);
      if (res && res.ok) {
        showStatus(`① 摘要精讀版 PDF 已匯出至：${res.path}`, "is-ok");
      } else if (res && !res.cancelled) {
        showStatus(res.error || "匯出摘要 PDF 失敗。", "is-err");
      } else {
        showStatus("");
      }
    } finally {
      btnExportSummaryPdf.disabled = false;
    }
  });

  // 匯出 ② 忠實全文翻譯 PDF
  btnExportTransPdf.addEventListener("click", async () => {
    const api = getPyApi();
    if (!api || state.paperSentences.length === 0) return;
    btnExportTransPdf.disabled = true;
    const layout = transPdfLayout.value;
    showStatus("正在透過 Edge 排版輸出「② 忠實全文翻譯 PDF」⋯⋯", "is-info");
    try {
      const res = await api.export_translation_pdf(state.paperSentences, state.paperFilename, layout);
      if (res && res.ok) {
        showStatus(`② 忠實全文翻譯 PDF 已匯出至：${res.path}`, "is-ok");
      } else if (res && !res.cancelled) {
        showStatus(res.error || "匯出全文翻譯 PDF 失敗。", "is-err");
      } else {
        showStatus("");
      }
    } finally {
      btnExportTransPdf.disabled = false;
    }
  });

  // 初始化（只讀本機設定，絕不自動呼叫任何外部 API）
  async function initApp() {
    attachHoverSync(litSrcPane, litTgtPane);
    attachHoverSync(paperSrcPane, paperTgtPane);
    setEmptyPane(litSrcPane, "貼上原文並點擊「開始文學翻譯與抽單字」。");
    setEmptyPane(litTgtPane, "譯文與雙關譯註會顯示於此。");
    setEmptyPane(paperSrcPane, "拖曳或選擇 .pdf 論文檔後，原文會顯示於此。");
    setEmptyPane(paperTgtPane, "論文忠實翻譯會逐段即時顯示於此。");
    renderVocabTable();

    applyLayoutPrefs(state.layoutMode, state.splitRatio, state.fontSize);

    const api = getPyApi();
    if (!api) return;

    const init = await api.get_initial_state();
    if (init && init.ok) {
      state.hasApiKey = init.has_api_key;
      state.apiKeyMasked = init.api_key_masked;
      state.selectedModel = init.model || "";
      applyTheme(init.theme || "light");
      applyLayoutPrefs(init.layout_mode || "split", init.split_ratio || 50, init.font_size || 16);
      updateApiKeyBadge();
      if (state.selectedModel) {
        modelCustom.value = state.selectedModel;
      }
    }
  }

  window.addEventListener("pywebviewready", initApp);
  if (document.readyState === "complete" || document.readyState === "interactive") {
    // 若非 pywebview 環境（例如測試頁開啟），仍先初始化基本 UI 狀態
    setTimeout(() => {
      if (!getPyApi()) initApp();
    }, 100);
  }
})();
