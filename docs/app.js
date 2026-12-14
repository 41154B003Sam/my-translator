/**
 * My Translator 純靜態網頁版前端控制腳本（GitHub Pages / Cloudflare Pages）
 * 資安紅線：
 * 1. 所有動態內容（原文、譯文、譯註、單字表、摘要、檔名、列印視圖）
 *    一律透過 document.createElement + textContent 純文字渲染，防範 XSS。
 * 2. 不硬編碼任何 API Key；金鑰僅保存於使用者本機瀏覽器 localStorage，
 *    並直連 Google 官方 https://generativelanguage.googleapis.com/v1beta。
 */

(function () {
  "use strict";

  const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
  const PDFJS_WORKER_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  const STORAGE_PREFIX = "my_translator_v1_";
  const STORAGE_KEYS = {
    apiKey: STORAGE_PREFIX + "api_key",
    model: STORAGE_PREFIX + "model",
    theme: STORAGE_PREFIX + "theme",
    layoutMode: STORAGE_PREFIX + "layout_mode",
    splitRatio: STORAGE_PREFIX + "split_ratio",
    fontSize: STORAGE_PREFIX + "font_size",
  };

  // ==================== 純邏輯核心函式（可於瀏覽器與 Node 單元測試共用） ====================

  function clampInt(val, defaultVal, minVal, maxVal) {
    const parsed = parseInt(val, 10);
    if (Number.isNaN(parsed)) return defaultVal;
    return Math.max(minVal, Math.min(maxVal, parsed));
  }

  function maskApiKey(key) {
    const clean = String(key || "").trim();
    if (!clean) return "";
    if (clean.length <= 8) return "****";
    return clean.slice(0, 4) + "..." + clean.slice(-4);
  }

  function modelSortTuple(modelId) {
    const mid = String(modelId || "").toLowerCase();
    const m = mid.match(/gemini-(\d+)(?:\.(\d+))?/);
    const major = m ? parseInt(m[1], 10) : 0;
    const minor = m && m[2] ? parseInt(m[2], 10) : 0;

    let tierRank = 10;
    if (mid.includes("carbon")) tierRank = 50;
    else if (mid.includes("neon")) tierRank = 45;
    else if (mid.includes("pro")) tierRank = 40;
    else if (mid.includes("hydrogen")) tierRank = 35;
    else if (mid.includes("flash") && !mid.includes("lite")) tierRank = 30;
    else if (mid.includes("flash-lite") || mid.includes("8b")) tierRank = 20;

    const previewPenalty = mid.includes("preview") || mid.includes("exp") ? -1 : 0;
    return [-major, -minor, -(tierRank + previewPenalty), mid];
  }

  function sortModels(models) {
    return [...(models || [])].sort((a, b) => {
      const ka = modelSortTuple(a.id);
      const kb = modelSortTuple(b.id);
      for (let i = 0; i < 3; i++) {
        if (ka[i] !== kb[i]) return ka[i] - kb[i];
      }
      return ka[3].localeCompare(kb[3]);
    });
  }

  function checkCandidateFinishReason(candidate) {
    const reason = String((candidate && candidate.finishReason) || "").trim().toUpperCase();
    if (reason === "RECITATION") {
      throw new Error(
        "內容觸發 Gemini 版權／文本複述保護（RECITATION），請減少單次上傳的圖片頁數（建議一次 1～3 頁）或縮短段落後重試。"
      );
    }
  }

  const PROTECTED_DOT = "\uE000";
  const MULTI_DOT_ABBREV = /\b(?:e\.g\.|i\.e\.|U\.S\.A?\.|U\.K\.|Ph\.D\.|a\.m\.|p\.m\.)/gi;
  const ABBREV_PATTERN = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Fig|Figs|Eq|Eqs|Tab|Sec|Ch|Vol|No|pp|vs|etc|cf|al|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\./gi;
  const DECIMAL_PATTERN = /(\d)\.(\d)/g;
  const INITIAL_PATTERN = /\b([A-Z])\.(?=\s+[A-Z])/g;
  const SENT_SPLIT_PATTERN = /(?<=[.!?。！？])(?:["'”’)\]]+)?\s+/;

  /**
   * 在瀏覽器本地將原文切分為編號句子（[{ id, src }, ...]），
   * 避免要求 Gemini 重複輸出原文觸發 RECITATION。
   */
  function splitSentencesLocal(text, startId) {
    const raw = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!raw) return [];

    const paragraphs = raw.split(/\n+/).map((p) => p.trim()).filter(Boolean);
    const result = [];
    let nextId = Number.isInteger(startId) ? startId : parseInt(startId, 10) || 1;

    for (const para of paragraphs) {
      let protectedText = para.replace(MULTI_DOT_ABBREV, (m) => m.replace(/\./g, PROTECTED_DOT));
      protectedText = protectedText.replace(ABBREV_PATTERN, (m) => m.replace(/\./g, PROTECTED_DOT));
      protectedText = protectedText.replace(DECIMAL_PATTERN, "$1" + PROTECTED_DOT + "$2");
      protectedText = protectedText.replace(INITIAL_PATTERN, "$1" + PROTECTED_DOT);

      const parts = protectedText.split(SENT_SPLIT_PATTERN);
      for (const part of parts) {
        const restored = part.split(PROTECTED_DOT).join(".").trim();
        if (restored) {
          result.push({ id: nextId, src: restored });
          nextId += 1;
        }
      }
    }
    return result;
  }

  function mergeTranslationsWithLocal(localSents, rawItems, includeNote) {
    const byId = new Map();
    const orderedFallback = [];

    for (const item of rawItems || []) {
      if (!item || typeof item !== "object") continue;
      orderedFallback.push(item);
      if (item.id !== undefined && item.id !== null) {
        const numId = parseInt(item.id, 10);
        if (!Number.isNaN(numId)) byId.set(numId, item);
      }
    }

    return (localSents || []).map((srcItem, idx) => {
      const sid = srcItem.id;
      let matched = byId.get(sid);
      if (!matched && idx < orderedFallback.length) {
        matched = orderedFallback[idx];
      }
      const tgt = String((matched && matched.tgt) || "").trim();
      const entry = { id: sid, src: srcItem.src, tgt };
      if (includeNote) {
        const noteRaw = matched ? matched.note : null;
        const noteStr = noteRaw !== null && noteRaw !== undefined ? String(noteRaw).trim() : "";
        entry.note = noteStr || null;
      }
      return entry;
    });
  }

  function extractJsonObject(rawText) {
    let text = String(rawText || "").trim();
    if (text.startsWith("```")) {
      text = text.replace(/^```[a-zA-Z0-9_-]*\s*/, "").replace(/\s*```$/, "").trim();
    }
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (_) {
      // 嘗試擷取最外層大括號
    }

    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      const candidate = text.slice(start, end + 1);
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch (err) {
        throw new Error(`模型回傳的 JSON 格式不完整，請重試一次（${err.message}）。`);
      }
    }
    throw new Error("模型未回傳有效的 JSON 結構，請稍後重試或切換其他模型。");
  }

  /**
   * 依 pdf.js 文字項目座標還原單頁閱讀順序（支援單欄與雙欄學術論文）：
   * - 將 PDF 由下往上的 y 座標轉為由上往下的 topY
   * - 同一水平高度若跨越中線且間距過大，先拆成獨立左右片段，避免雙欄同行文字黏在一起
   * - 判定雙欄時依序輸出：跨欄頁首標題 -> 左欄由上到下 -> 右欄由上到下 -> 跨欄中段／頁尾
   */
  function orderPdfPageItemsTwoColumn(items, pageWidth, pageHeight) {
    const pw = pageWidth || 612;
    const ph = pageHeight || 792;
    const midX = pw / 2;

    const rawTokens = [];
    for (const item of items || []) {
      const str = String((item && item.str) || "").trim();
      if (!str) continue;
      const tr = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
      const x0 = Number(tr[4]) || 0;
      const yPdf = Number(tr[5]) || 0;
      const fontH = Math.abs(Number(tr[3]) || Number(item.height) || 10);
      const w = Number(item.width) || Math.max(str.length * (fontH * 0.48), 4);
      const x1 = x0 + w;
      const topY = ph - yPdf;

      // 過濾極端頁首／頁尾純頁碼雜訊
      if ((topY < ph * 0.06 || topY > ph * 0.94) && /^[\d\s\-–—|/]+$/.test(str)) {
        continue;
      }
      rawTokens.push({ x0, x1, topY, height: fontH, str });
    }

    if (rawTokens.length === 0) return [];

    // 依 topY 由上而下、x0 由左而右排序
    rawTokens.sort((a, b) => (Math.abs(a.topY - b.topY) <= 3.5 ? a.x0 - b.x0 : a.topY - b.topY));

    // 合併為同一行片段（若同列但中間出現跨欄大空白則拆成不同片段）
    const segments = [];
    for (const tok of rawTokens) {
      let target = null;
      for (let i = segments.length - 1; i >= 0; i--) {
        const seg = segments[i];
        if (Math.abs(seg.topY - tok.topY) > Math.max(4.5, Math.min(seg.height, tok.height) * 0.55)) {
          if (tok.topY - seg.topY > 24) break;
          continue;
        }
        const gap = tok.x0 - seg.x1;
        const crossesMidWithGap = seg.x1 <= midX + 18 && tok.x0 >= midX - 18 && gap > pw * 0.035;
        if (gap >= -4 && gap < pw * 0.09 && !crossesMidWithGap) {
          target = seg;
          break;
        }
      }

      if (target) {
        const needSpace = tok.x0 - target.x1 > 1.2 && !target.text.endsWith("-");
        target.text = target.text.endsWith("-") && /^[A-Za-z]/.test(tok.str)
          ? target.text.slice(0, -1) + tok.str
          : target.text + (needSpace ? " " : "") + tok.str;
        target.x0 = Math.min(target.x0, tok.x0);
        target.x1 = Math.max(target.x1, tok.x1);
        target.topY = (target.topY + tok.topY) / 2;
        target.height = Math.max(target.height, tok.height);
      } else {
        segments.push({
          x0: tok.x0,
          x1: tok.x1,
          topY: tok.topY,
          bottomY: tok.topY + tok.height,
          height: tok.height,
          text: tok.str,
        });
      }
    }

    // 將同一欄內垂直相鄰的行聚合成段落區塊
    function groupColumnLines(lines) {
      if (lines.length === 0) return [];
      const sorted = [...lines].sort((a, b) => (Math.abs(a.topY - b.topY) <= 2 ? a.x0 - b.x0 : a.topY - b.topY));
      const paras = [];
      let cur = {
        x0: sorted[0].x0,
        x1: sorted[0].x1,
        topY: sorted[0].topY,
        bottomY: sorted[0].topY + sorted[0].height,
        height: sorted[0].height,
        lines: [sorted[0].text],
      };

      for (let i = 1; i < sorted.length; i++) {
        const ln = sorted[i];
        const vGap = ln.topY - cur.bottomY;
        const lineStepThreshold = Math.max(cur.height, ln.height) * 1.45;
        if (vGap <= lineStepThreshold) {
          cur.lines.push(ln.text);
          cur.x0 = Math.min(cur.x0, ln.x0);
          cur.x1 = Math.max(cur.x1, ln.x1);
          cur.bottomY = Math.max(cur.bottomY, ln.topY + ln.height);
          cur.height = Math.max(cur.height, ln.height);
        } else {
          paras.push(cur);
          cur = {
            x0: ln.x0,
            x1: ln.x1,
            topY: ln.topY,
            bottomY: ln.topY + ln.height,
            height: ln.height,
            lines: [ln.text],
          };
        }
      }
      paras.push(cur);

      return paras
        .map((p) => {
          let joined = p.lines.join("\n");
          joined = joined.replace(/([A-Za-z])-\n([A-Za-z])/g, "$1$2");
          joined = joined.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
          return { x0: p.x0, x1: p.x1, topY: p.topY, bottomY: p.bottomY, text: joined };
        })
        .filter((p) => p.text.length > 0);
    }

    const leftLines = [];
    const rightLines = [];
    const fullLines = [];

    for (const seg of segments) {
      const width = seg.x1 - seg.x0;
      if (width > pw * 0.56 && seg.x0 < midX - 15 && seg.x1 > midX + 15) {
        fullLines.push(seg);
      } else if (seg.x1 <= midX + 24) {
        leftLines.push(seg);
      } else if (seg.x0 >= midX - 24) {
        rightLines.push(seg);
      } else {
        fullLines.push(seg);
      }
    }

    const leftBlocks = groupColumnLines(leftLines);
    const rightBlocks = groupColumnLines(rightLines);
    const fullBlocks = groupColumnLines(fullLines);

    let ordered;
    if (leftBlocks.length >= 2 && rightBlocks.length >= 2) {
      const allCols = [...leftBlocks, ...rightBlocks];
      const colTopY = Math.min(...allCols.map((b) => b.topY));
      const colBottomY = Math.max(...allCols.map((b) => b.bottomY));

      const topFull = fullBlocks.filter((b) => b.topY < colTopY + 10).sort((a, b) => a.topY - b.topY || a.x0 - b.x0);
      const midFull = fullBlocks
        .filter((b) => b.topY >= colTopY + 10 && b.topY <= colBottomY - 10)
        .sort((a, b) => a.topY - b.topY || a.x0 - b.x0);
      const bottomFull = fullBlocks.filter((b) => b.topY > colBottomY - 10).sort((a, b) => a.topY - b.topY || a.x0 - b.x0);

      ordered = [...topFull, ...leftBlocks, ...rightBlocks, ...midFull, ...bottomFull];
    } else {
      ordered = groupColumnLines(segments);
    }

    return ordered.map((b) => b.text);
  }

  function chunkText(fullText, targetChars = 1900, maxChars = 2500) {
    const paragraphs = String(fullText || "")
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paragraphs.length === 0) return [];

    const expanded = [];
    for (const para of paragraphs) {
      if (para.length <= maxChars) {
        expanded.push(para);
      } else {
        const sents = para.split(/(?<=[.!?。！？])\s+/);
        let buf = "";
        for (const s of sents) {
          if (buf && buf.length + s.length + 1 > maxChars) {
            expanded.push(buf.trim());
            buf = s;
          } else {
            buf = buf ? `${buf} ${s}`.trim() : s;
          }
        }
        if (buf) expanded.push(buf.trim());
      }
    }

    const chunks = [];
    let current = [];
    let currentLen = 0;

    for (const para of expanded) {
      const addLen = para.length + (current.length ? 2 : 0);
      if (
        current.length &&
        (currentLen + addLen > maxChars || (currentLen >= targetChars && currentLen + addLen > targetChars))
      ) {
        chunks.push(current.join("\n\n"));
        current = [para];
        currentLen = para.length;
      } else {
        current.push(para);
        currentLen += addLen;
      }
    }
    if (current.length) chunks.push(current.join("\n\n"));
    return chunks;
  }

  // 若在 Node.js 測試環境中執行，匯出純邏輯函式後直接返回
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      clampInt,
      maskApiKey,
      sortModels,
      checkCandidateFinishReason,
      splitSentencesLocal,
      mergeTranslationsWithLocal,
      extractJsonObject,
      orderPdfPageItemsTwoColumn,
      chunkText,
    };
  }

  if (typeof document === "undefined" || typeof window === "undefined") {
    return;
  }

  // ==================== 瀏覽器 localStorage 與 Gemini API 呼叫 ====================

  function readStorage(key, fallback) {
    try {
      const val = window.localStorage.getItem(key);
      return val !== null ? val : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeStorage(key, val) {
    try {
      if (val === "" || val === null || val === undefined) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, String(val));
      }
    } catch (_) {
      // 忽略無痕模式或受限環境儲存錯誤
    }
  }

  function getCleanApiKey() {
    const raw = readStorage(STORAGE_KEYS.apiKey, "");
    const key = String(raw || "").trim().replace(/^["']|["']$/g, "").trim();
    if (!key) {
      throw new Error("尚未設定 Gemini API Key，請先點擊右上角「API 設定」填入您的金鑰。");
    }
    return key;
  }

  async function fetchGeminiJson(url, method, payload) {
    const options = {
      method: method || "GET",
      headers: { "Content-Type": "application/json; charset=utf-8" },
    };
    if (payload !== undefined && payload !== null) {
      options.body = JSON.stringify(payload);
    }

    let resp;
    try {
      resp = await fetch(url, options);
    } catch (err) {
      throw new Error(`無法連線至 Google Gemini 伺服器，請檢查網路連線：${err.message}`);
    }

    const rawText = await resp.text();
    let parsedBody = null;
    try {
      parsedBody = rawText ? JSON.parse(rawText) : {};
    } catch (_) {
      parsedBody = null;
    }

    if (!resp.ok) {
      const detail = (parsedBody && parsedBody.error && parsedBody.error.message) || rawText || `HTTP ${resp.status}`;
      const low = detail.toLowerCase();
      if (resp.status === 400 && (low.includes("api key not valid") || low.includes("api_key_invalid"))) {
        throw new Error("API Key 無效，請確認是否完整複製自 Google AI Studio。");
      }
      if (resp.status === 403) {
        throw new Error(`權限不足（HTTP 403）：您的 API Key 或計費層級可能尚未開通此模型。原始訊息：${detail}`);
      }
      if (resp.status === 404) {
        throw new Error(`找不到指定的模型（HTTP 404）：請點「更新模型」選擇可用模型。原始訊息：${detail}`);
      }
      if (resp.status === 429) {
        throw new Error("已達 API 速率或配額上限（HTTP 429），請稍候片刻再試，或切換至其他可用模型。");
      }
      throw new Error(`Gemini API 請求失敗（HTTP ${resp.status}）：${detail}`);
    }

    if (!parsedBody || typeof parsedBody !== "object") {
      throw new Error("無法解析 Gemini 伺服器回傳的回應格式。");
    }
    return parsedBody;
  }

  async function apiListModels() {
    const key = getCleanApiKey();
    const excluded = [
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
    ];

    const models = [];
    let pageToken = "";

    while (true) {
      const params = new URLSearchParams({ key, pageSize: "100" });
      if (pageToken) params.set("pageToken", pageToken);
      const url = `${API_BASE}/models?${params.toString()}`;
      const data = await fetchGeminiJson(url, "GET");

      for (const item of data.models || []) {
        const methods = item.supportedGenerationMethods || [];
        if (!methods.includes("generateContent")) continue;
        const fullName = String(item.name || "");
        const modelId = fullName.startsWith("models/") ? fullName.slice(7) : fullName;
        const low = modelId.toLowerCase();
        if (!low.startsWith("gemini")) continue;
        if (excluded.some((bad) => low.includes(bad))) continue;
        models.push({
          id: modelId,
          display_name: item.displayName || modelId,
          description: item.description || "",
        });
      }

      pageToken = data.nextPageToken || "";
      if (!pageToken) break;
    }

    const seen = new Set();
    const unique = [];
    for (const m of sortModels(models)) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        unique.push(m);
      }
    }
    return unique;
  }

  function buildContentParts(prompt, images) {
    const parts = [{ text: prompt }];
    for (const img of images || []) {
      if (!img || typeof img !== "object") continue;
      const rawB64 = String(img.data_base64 || "").trim();
      if (!rawB64) continue;
      let mime = String(img.mime_type || "").trim();
      let payload = rawB64;
      if (rawB64.startsWith("data:") && rawB64.includes(",")) {
        const commaIdx = rawB64.indexOf(",");
        const header = rawB64.slice(0, commaIdx);
        payload = rawB64.slice(commaIdx + 1);
        if (!mime && header.includes(";base64")) {
          mime = header.slice(5, header.indexOf(";base64")).trim();
        }
      }
      if (!mime || !mime.startsWith("image/")) mime = "image/png";
      if (payload) {
        parts.push({ inlineData: { mimeType: mime, data: payload } });
      }
    }
    return parts;
  }

  async function apiGenerateJson(model, prompt, temperature, images) {
    const key = getCleanApiKey();
    const modelId = String(model || "").trim();
    if (!modelId) throw new Error("請先選擇或輸入要使用的 Gemini 模型 ID。");

    const url = `${API_BASE}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(key)}`;
    const requestParts = buildContentParts(prompt, images);

    const bodyJsonMode = {
      contents: [{ parts: requestParts }],
      generationConfig: {
        temperature,
        responseMimeType: "application/json",
      },
    };

    let resp;
    try {
      resp = await fetchGeminiJson(url, "POST", bodyJsonMode);
    } catch (err) {
      const msg = String(err.message || "").toLowerCase();
      if (msg.includes("responsemimetype") || msg.includes("json mode") || msg.includes("mime type")) {
        const bodyPlain = {
          contents: [{ parts: requestParts }],
          generationConfig: { temperature },
        };
        resp = await fetchGeminiJson(url, "POST", bodyPlain);
      } else {
        throw err;
      }
    }

    const candidates = resp.candidates || [];
    if (candidates.length === 0) {
      const blockReason = resp.promptFeedback && resp.promptFeedback.blockReason;
      if (blockReason) {
        throw new Error(`請求遭到安全過濾器阻擋（原因：${blockReason}）。`);
      }
      throw new Error("Gemini 未回傳任何候選內容，請稍後再試。");
    }

    checkCandidateFinishReason(candidates[0]);

    const contentParts = (candidates[0].content && candidates[0].content.parts) || [];
    const rawText = contentParts.map((p) => (p && p.text) || "").join("");
    if (!rawText.trim()) {
      throw new Error("Gemini 回傳了空白內容，請稍後再試。");
    }

    const parsed = extractJsonObject(rawText);
    const usage = resp.usageMetadata || {};
    return { parsed, usage };
  }

  async function apiTranslateLiterature(text, model, images) {
    const cleaned = String(text || "").trim();
    const imgList = (images || []).filter((img) => img && img.data_base64);
    if (!cleaned && imgList.length === 0) {
      throw new Error("請先貼上要翻譯的文學文本，或上傳至少一張書頁圖片。");
    }

    let parsed;
    let usage;
    let sentences = [];

    if (imgList.length === 0) {
      const localSents = splitSentencesLocal(cleaned, 1);
      const numberedLines = localSents.map((s) => `[${s.id}] ${s.src}`).join("\n");

      const prompt = `你是一位精通外語文學與繁體中文（台灣慣用語）的專業文學譯者與英文教學專家。
以下已將外語文學原文按句切分並編號，請完成兩項任務並嚴格以單一 JSON 物件回傳（不要加上任何 JSON 以外的文字）：

【任務一：逐句編號文學翻譯（sentences）】
1. 針對每一個編號 \`id\`，在 \`tgt\` 寫出對應的繁體中文翻譯。**嚴禁在 JSON 中重複輸出原文 \`src\` 欄位**，以節省輸出並避免觸發複述保護。
2. 在保留原文語意、語氣、意象與情感張力的前提下，遇到道地俚語、雙關語（pun）、文化笑話或修辭時，請翻成自然流暢、有韻味的繁體中文，不必為了表面字對字而翻得生硬。
3. 請務必為每一個輸入編號都產出對應的 \`id\` 與 \`tgt\`。
4. 若某一句包含雙關語、文化典故或較大幅度意譯，請在該句的 \`note\` 欄位用 1～2 句簡短說明原文的梗或字面意義；一般無需特別說明的句子，\`note\` 請填 \`null\`。

【任務二：台灣高中程度（含）以上單字與片語表（vocab）】
1. 從原文挑選屬於「台灣高中英文程度（含）以上」的重要單字與慣用片語（約大考中心 7000 單字 Level 3～6、大學詞彙、進階文學片語，約 CEFR B1+～C2）。
2. 請嚴格排除國小與國中基礎單字（例如 happy, house, people, walk, important 等）。
3. 每個項目請提供：\`word\`（原形單字或片語）、\`pos\`（詞性，如 n. / v. / adj. / adv. / phr.）、\`meaning\`（核心中文釋義）、\`context_meaning\`（在此段語境中的確切含義）、\`level\`（請從「高中基礎 (Level 3-4)」、「高中進階 (Level 5-6)」、「大學／文學進階」擇一標註）。

【嚴格 JSON 輸出格式（禁止輸出 src）】
{
  "sentences": [
    {
      "id": 1,
      "tgt": "對應的道地繁體中文翻譯。",
      "note": null
    }
  ],
  "vocab": [
    {
      "word": "ephemeral",
      "pos": "adj.",
      "meaning": "短暫的、朝生暮死的",
      "context_meaning": "在此句中形容青春記憶轉瞬即逝",
      "level": "大學／文學進階"
    }
  ]
}

【已編號的原文如下】
${numberedLines}`;

      const res = await apiGenerateJson(model, prompt, 0.35);
      parsed = res.parsed;
      usage = res.usage;
      sentences = mergeTranslationsWithLocal(localSents, parsed.sentences || [], true);
    } else {
      const inputBlocks = [
        `【圖片輸入】\n已附上 ${imgList.length} 張外語文學書頁／截圖。請依圖片順序完整辨識其中的外語正文（自動忽略頁碼、頁首書名與無關邊框），並將辨識後的原文逐句填入 \`sentences[].src\`。`,
      ];
      if (cleaned) {
        inputBlocks.push(`【補充文字輸入】\n${cleaned}`);
      }
      const prompt = `你是一位精通外語文學與繁體中文（台灣慣用語）的專業文學譯者與英文教學專家。
請處理以下外語文學內容，完成兩項任務並嚴格以單一 JSON 物件回傳（不要加上任何 JSON 以外的文字）：

【任務一：逐句對齊文學翻譯（sentences）】
1. 將原文自然切分為句子，保留原文每一句的完整性於 \`src\`，並在 \`tgt\` 寫出對應的繁體中文翻譯。
2. 在保留原文語意、語氣、意象與情感張力的前提下，遇到道地俚語、雙關語（pun）、文化笑話或修辭時，請翻成自然流暢、有韻味的繁體中文，不必為了表面字對字而翻得生硬。
3. 透過「逐句編號對齊（id: 1, 2, 3...）」，確保讀者永遠能從每一句譯文對應回原文。
4. 若某一句包含雙關語、文化典故或較大幅度意譯，請在該句的 \`note\` 欄位用 1～2 句簡短說明原文的梗或字面意義；一般無需特別說明的句子，\`note\` 請填 \`null\`。

【任務二：台灣高中程度（含）以上單字與片語表（vocab）】
1. 從原文挑選屬於「台灣高中英文程度（含）以上」的重要單字與慣用片語（約大考中心 7000 單字 Level 3～6、大學詞彙、進階文學片語，約 CEFR B1+～C2）。
2. 請嚴格排除國小與國中基礎單字（例如 happy, house, people, walk, important 等）。
3. 每個項目請提供：\`word\`（原形單字或片語）、\`pos\`（詞性，如 n. / v. / adj. / adv. / phr.）、\`meaning\`（核心中文釋義）、\`context_meaning\`（在此段語境中的確切含義）、\`level\`（請從「高中基礎 (Level 3-4)」、「高中進階 (Level 5-6)」、「大學／文學進階」擇一標註）。

【嚴格 JSON 輸出格式】
{
  "sentences": [
    {
      "id": 1,
      "src": "Original sentence.",
      "tgt": "對應的道地繁體中文翻譯。",
      "note": null
    }
  ],
  "vocab": [
    {
      "word": "ephemeral",
      "pos": "adj.",
      "meaning": "短暫的、朝生暮死的",
      "context_meaning": "在此句中形容青春記憶轉瞬即逝",
      "level": "大學／文學進階"
    }
  ]
}

${inputBlocks.join("\n\n")}`;

      const res = await apiGenerateJson(model, prompt, 0.35, imgList);
      parsed = res.parsed;
      usage = res.usage;
      const rawSentences = parsed.sentences || [];
      let idx = 1;
      for (const item of rawSentences) {
        if (!item || typeof item !== "object") continue;
        const src = String(item.src || "").trim();
        const tgt = String(item.tgt || "").trim();
        const noteRaw = item.note;
        const note = noteRaw !== null && noteRaw !== undefined && String(noteRaw).trim() ? String(noteRaw).trim() : null;
        if (src || tgt) {
          sentences.push({ id: idx, src, tgt, note });
          idx += 1;
        }
      }
    }

    const vocab = [];
    for (const item of parsed.vocab || []) {
      if (!item || typeof item !== "object") continue;
      const word = String(item.word || "").trim();
      if (!word) continue;
      vocab.push({
        word,
        pos: String(item.pos || "").trim(),
        meaning: String(item.meaning || "").trim(),
        context_meaning: String(item.context_meaning || "").trim(),
        level: String(item.level || "高中進階 (Level 5-6)").trim(),
      });
    }

    return { sentences, vocab, usage };
  }

  async function apiTranslatePaperChunk(chunkTextStr, startId, model) {
    const cleaned = String(chunkTextStr || "").trim();
    if (!cleaned) return { sentences: [], usage: {} };

    const localSents = splitSentencesLocal(cleaned, startId);
    if (localSents.length === 0) return { sentences: [], usage: {} };

    const numberedLines = localSents.map((s) => `[${s.id}] ${s.src}`).join("\n");
    const prompt = `你是一位專業的學術論文翻譯專家，以下已將英文論文段落按句切分並編號，請逐句翻譯為忠實、精確、流暢的繁體中文（台灣學術慣用語）。

【翻譯規範】
1. 嚴格忠實於原文專業定義與邏輯，不得自行刪減數據、條件或改寫研究結論。
2. 關鍵學術專有名詞、模型或演算法名稱在首次出現或關鍵處保留英文括號對照，例如：\`注意力機制（Attention Mechanism）\`。
3. 數學符號、變數名稱、引用標記（如 [1], Eq. (2), Table 1）請原樣保留。
4. 請針對每一個編號 \`id\` 只輸出 \`id\` 與 \`tgt\`，**嚴禁在 JSON 中重複輸出原文 \`src\` 欄位**（以防觸發複述保護並節省 Token）。

【嚴格 JSON 輸出格式（禁止輸出 src）】
{
  "sentences": [
    {
      "id": ${startId},
      "tgt": "我們提出了一種新穎的架構⋯⋯"
    }
  ]
}

【已編號的論文原文如下】
${numberedLines}`;

    const { parsed, usage } = await apiGenerateJson(model, prompt, 0.2);
    const sentences = mergeTranslationsWithLocal(localSents, parsed.sentences || [], false);
    return { sentences, usage };
  }

  async function apiSummarizePaper(fullText, model) {
    const cleaned = String(fullText || "").trim();
    if (!cleaned) throw new Error("目前尚未載入論文全文，請先匯入 PDF 檔案。");

    const excerpt = cleaned.slice(0, 250000);
    const prompt = `你是一位頂尖學術論文導讀專家。請深度消化以下論文全文，以繁體中文（台灣學術慣用語）產出一份清晰、精準、可直接快速讀懂整篇論文的「結構化精讀摘要」。
關鍵專有名詞請保留英文括號對照，並嚴格輸出為單一 JSON 物件（不要包含任何 JSON 以外的文字）：

{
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
}

【論文內容如下】
${excerpt}`;

    const { parsed, usage } = await apiGenerateJson(model, prompt, 0.25);
    const summary = {
      title: String(parsed.title || "未命名論文").trim(),
      topic: String(parsed.topic || "").trim(),
      problem_and_motivation: String(parsed.problem_and_motivation || "").trim(),
      methodology: String(parsed.methodology || "").trim(),
      experiments_and_findings: String(parsed.experiments_and_findings || "").trim(),
      contributions_and_limitations: String(parsed.contributions_and_limitations || "").trim(),
      key_takeaways: (Array.isArray(parsed.key_takeaways) ? parsed.key_takeaways : [])
        .map((x) => String(x || "").trim())
        .filter(Boolean),
    };
    return { summary, usage };
  }

  // ==================== 瀏覽器本地 pdf.js 解析 ====================

  async function extractPdfFileInBrowser(file) {
    if (!window.pdfjsLib) {
      throw new Error("pdf.js 尚未載入完成，請確認網路連線後重新整理頁面。");
    }
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    }

    const buffer = await file.arrayBuffer();
    const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
    const pdfDoc = await loadingTask.promise;

    const pageCount = pdfDoc.numPages;
    const allParagraphs = [];
    let nonEmptyPages = 0;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent();
      const paras = orderPdfPageItemsTwoColumn(textContent.items || [], viewport.width, viewport.height);
      if (paras.length > 0) {
        nonEmptyPages += 1;
        allParagraphs.push(...paras);
      }
    }

    const fullText = allParagraphs.join("\n\n").trim();
    if (!fullText) {
      throw new Error("此 PDF 無法抽出文字（可能是純圖片掃描檔，需先經 OCR 辨識）。");
    }
    const chunks = chunkText(fullText);
    return {
      filename: file.name || "paper.pdf",
      page_count: pageCount,
      non_empty_pages: nonEmptyPages,
      total_chars: fullText.length,
      chunk_count: chunks.length,
      full_text: fullText,
      chunks,
    };
  }

  // ==================== UI 狀態與 DOM 綁定 ====================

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

  // 版面控制列 DOM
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
  const litImgFileInput = document.getElementById("lit-img-file-input");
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
  const pdfFileInput = document.getElementById("pdf-file-input");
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

  // 列印專用容器與 API 彈窗 DOM
  const printSheet = document.getElementById("print-sheet");
  const apiModal = document.getElementById("api-modal");
  const apiKeyStatus = document.getElementById("api-key-status");
  const apiKeyInput = document.getElementById("api-key-input");
  const btnSaveKey = document.getElementById("btn-save-key");
  const btnClearKey = document.getElementById("btn-clear-key");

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
    const ratio = clampInt(splitRatio, 50, 30, 70);
    const size = clampInt(fontSize, 16, 14, 22);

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

  function persistUiPrefs() {
    writeStorage(STORAGE_KEYS.theme, state.theme);
    writeStorage(STORAGE_KEYS.layoutMode, state.layoutMode);
    writeStorage(STORAGE_KEYS.splitRatio, state.splitRatio);
    writeStorage(STORAGE_KEYS.fontSize, state.fontSize);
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
      opt.textContent = m.display_name && m.display_name !== m.id ? `${m.id} — ${m.display_name}` : m.id;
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

  function appendSentencesToPanes(sentences, srcPane, tgtPane, replaceAll, showNotes) {
    if (replaceAll) {
      srcPane.replaceChildren();
      tgtPane.replaceChildren();
    } else {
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

      const srcSpan = document.createElement("span");
      srcSpan.className = "sent";
      srcSpan.dataset.sentId = idStr;
      srcSpan.textContent = item.src || "";
      srcFrag.appendChild(srcSpan);
      srcFrag.appendChild(document.createTextNode(" "));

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

  // ==================== 專屬 @media print 雙份 PDF 匯出 ====================

  function triggerPrintWithNodes(nodes, documentTitle) {
    const prevTitle = document.title;
    printSheet.replaceChildren(...nodes);
    if (documentTitle) document.title = documentTitle;

    let cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      printSheet.replaceChildren();
      document.title = prevTitle;
      window.removeEventListener("afterprint", cleanup);
    }

    window.addEventListener("afterprint", cleanup);
    window.print();
    setTimeout(cleanup, 1500);
  }

  function exportSummaryViaPrint() {
    if (!state.paperSummary) return;
    const summary = state.paperSummary;
    const nodes = [];

    const header = document.createElement("div");
    header.className = "print-header";
    const h1 = document.createElement("h1");
    h1.className = "print-title";
    h1.textContent = summary.title || state.paperFilename || "論文結構化精讀摘要";
    const meta = document.createElement("p");
    meta.className = "print-meta";
    meta.textContent = `來源檔案：${state.paperFilename || "未命名.pdf"}｜類型：摘要精讀版`;
    header.append(h1, meta);
    nodes.push(header);

    if (Array.isArray(summary.key_takeaways) && summary.key_takeaways.length > 0) {
      const sec = document.createElement("section");
      sec.className = "print-section";
      const h2 = document.createElement("h2");
      h2.textContent = "核心重點速覽（Key Takeaways）";
      const ul = document.createElement("ul");
      for (const pt of summary.key_takeaways) {
        const li = document.createElement("li");
        li.textContent = pt;
        ul.appendChild(li);
      }
      sec.append(h2, ul);
      nodes.push(sec);
    }

    const blocks = [
      ["研究領域與核心主題", summary.topic],
      ["研究問題與動機（Problem & Motivation）", summary.problem_and_motivation],
      ["核心方法與架構（Methodology）", summary.methodology],
      ["實驗設定與關鍵結果（Experiments & Key Findings）", summary.experiments_and_findings],
      ["主要貢獻與研究限制（Contributions & Limitations）", summary.contributions_and_limitations],
    ];
    for (const [heading, text] of blocks) {
      const sec = document.createElement("section");
      sec.className = "print-section";
      const h2 = document.createElement("h2");
      h2.textContent = heading;
      const p = document.createElement("p");
      p.textContent = text || "（無內容）";
      sec.append(h2, p);
      nodes.push(sec);
    }

    const baseName = (state.paperFilename || "paper").replace(/\.pdf$/i, "");
    showStatus("已開啟瀏覽器列印視窗，請將目的地選為「另存為 PDF」即可儲存「① 摘要精讀版 PDF」。", "is-info");
    triggerPrintWithNodes(nodes, `${baseName}_摘要精讀版`);
  }

  function exportTranslationViaPrint(layout) {
    if (state.paperSentences.length === 0) return;
    const nodes = [];
    const isZhOnly = layout === "zh_only";

    const header = document.createElement("div");
    header.className = "print-header";
    const h1 = document.createElement("h1");
    h1.className = "print-title";
    h1.textContent = `${state.paperFilename || "學術論文"} — ${isZhOnly ? "純中文全文翻譯版" : "雙語逐句對照翻譯版"}`;
    const meta = document.createElement("p");
    meta.className = "print-meta";
    meta.textContent = `共 ${state.paperSentences.length} 句｜由 My Translator 本地整理匯出`;
    header.append(h1, meta);
    nodes.push(header);

    if (isZhOnly) {
      for (const s of state.paperSentences) {
        const p = document.createElement("p");
        p.className = "print-zh-para";
        p.textContent = s.tgt || "";
        nodes.push(p);
      }
    } else {
      const table = document.createElement("table");
      table.className = "print-bilingual-table";
      const thead = document.createElement("thead");
      const headTr = document.createElement("tr");
      const headers = [
        ["#", "print-col-id"],
        ["論文原文", "print-col-src"],
        ["繁體中文忠實譯文", "print-col-tgt"],
      ];
      for (const [label, cls] of headers) {
        const th = document.createElement("th");
        th.className = cls;
        th.textContent = label;
        headTr.appendChild(th);
      }
      thead.appendChild(headTr);

      const tbody = document.createElement("tbody");
      for (const s of state.paperSentences) {
        const tr = document.createElement("tr");
        const tdId = document.createElement("td");
        tdId.className = "print-col-id";
        tdId.textContent = String(s.id);
        const tdSrc = document.createElement("td");
        tdSrc.className = "print-col-src";
        tdSrc.textContent = s.src || "";
        const tdTgt = document.createElement("td");
        tdTgt.className = "print-col-tgt";
        tdTgt.textContent = s.tgt || "";
        tr.append(tdId, tdSrc, tdTgt);
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      nodes.push(table);
    }

    const baseName = (state.paperFilename || "paper").replace(/\.pdf$/i, "");
    showStatus("已開啟瀏覽器列印視窗，請將目的地選為「另存為 PDF」即可儲存「② 忠實全文翻譯 PDF」。", "is-info");
    triggerPrintWithNodes(nodes, `${baseName}_${isZhOnly ? "純中文全文" : "雙語對照全文"}`);
  }

  function exportVocabCsvClientSide() {
    if (state.litVocab.length === 0) return;
    const escapeCsv = (val) => `"${String(val || "").replace(/"/g, '""')}"`;
    const rows = [
      ["單字/片語", "詞性", "核心釋義", "此句語境含義", "程度"].map(escapeCsv).join(","),
      ...state.litVocab.map((v) =>
        [v.word, v.pos, v.meaning, v.context_meaning, v.level].map(escapeCsv).join(",")
      ),
    ];
    const csvContent = "\uFEFF" + rows.join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "my_translator_vocab.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus("已下載單字表 CSV（my_translator_vocab.csv）。", "is-ok");
  }

  // ==================== 事件綁定 ====================

  tabLit.addEventListener("click", () => switchMode("lit"));
  tabPaper.addEventListener("click", () => switchMode("paper"));

  btnThemeToggle.addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
    persistUiPrefs();
  });

  btnLayoutToggle.addEventListener("click", () => {
    const nextMode = state.layoutMode === "split" ? "stacked" : "split";
    applyLayoutPrefs(nextMode, state.splitRatio, state.fontSize);
    persistUiPrefs();
  });

  ratioPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextRatio = parseInt(btn.dataset.ratio, 10) || 50;
      applyLayoutPrefs(state.layoutMode, nextRatio, state.fontSize);
      persistUiPrefs();
    });
  });

  splitRatioSlider.addEventListener("input", () => {
    const nextRatio = parseInt(splitRatioSlider.value, 10) || 50;
    applyLayoutPrefs(state.layoutMode, nextRatio, state.fontSize);
  });

  splitRatioSlider.addEventListener("change", () => {
    persistUiPrefs();
  });

  btnFontDec.addEventListener("click", () => {
    if (state.fontSize <= 14) return;
    applyLayoutPrefs(state.layoutMode, state.splitRatio, state.fontSize - 1);
    persistUiPrefs();
  });

  btnFontInc.addEventListener("click", () => {
    if (state.fontSize >= 22) return;
    applyLayoutPrefs(state.layoutMode, state.splitRatio, state.fontSize + 1);
    persistUiPrefs();
  });

  modelSelect.addEventListener("change", () => {
    modelCustom.value = "";
    state.selectedModel = modelSelect.value;
    writeStorage(STORAGE_KEYS.model, state.selectedModel);
  });

  modelCustom.addEventListener("change", () => {
    const val = modelCustom.value.trim();
    if (val) {
      state.selectedModel = val;
      writeStorage(STORAGE_KEYS.model, val);
    }
  });

  btnApiSettings.addEventListener("click", () => {
    apiKeyInput.value = "";
    updateApiKeyBadge();
    apiModal.showModal();
  });

  btnSaveKey.addEventListener("click", () => {
    const val = apiKeyInput.value.trim();
    if (!val) {
      showStatus("請先輸入有效的 Gemini API Key。", "is-err");
      return;
    }
    writeStorage(STORAGE_KEYS.apiKey, val);
    state.hasApiKey = true;
    state.apiKeyMasked = maskApiKey(val);
    updateApiKeyBadge();
    apiModal.close();
    showStatus("API Key 已安全保存在瀏覽器 localStorage。建議點「🔄 更新模型」取得最新可用模型清單。", "is-ok");
  });

  btnClearKey.addEventListener("click", () => {
    writeStorage(STORAGE_KEYS.apiKey, "");
    state.hasApiKey = false;
    state.apiKeyMasked = "";
    updateApiKeyBadge();
    apiModal.close();
    showStatus("已清除瀏覽器儲存的 API Key。", "is-info");
  });

  btnRefreshModels.addEventListener("click", async () => {
    btnRefreshModels.disabled = true;
    showStatus("正在向 Google API 查詢您的金鑰可用模型清單⋯⋯", "is-info");
    try {
      const models = await apiListModels();
      populateModelOptions(models, getActiveModel() || state.selectedModel);
      const chosen = modelSelect.value;
      if (chosen) {
        state.selectedModel = chosen;
        writeStorage(STORAGE_KEYS.model, chosen);
      }
      showStatus(`已載入 ${models.length} 個可用 Gemini 模型（已將最新世代排在最上方）。`, "is-ok");
    } catch (err) {
      showStatus(err.message || "查詢模型清單失敗。", "is-err");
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

  btnLitPickImg.addEventListener("click", () => litImgFileInput.click());
  litImgDropzone.addEventListener("click", () => litImgFileInput.click());
  litImgDropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      litImgFileInput.click();
    }
  });
  litImgFileInput.addEventListener("change", () => {
    if (litImgFileInput.files && litImgFileInput.files.length > 0) {
      addLitImageFiles(litImgFileInput.files);
      litImgFileInput.value = "";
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
      const res = await apiTranslateLiterature(text, model, state.litImages);
      state.litSentences = res.sentences || [];
      state.litVocab = res.vocab || [];
      litSentCount.textContent = `${state.litSentences.length} 句`;
      const totalTokens = (res.usage && res.usage.totalTokenCount) || 0;
      litUsageMeta.textContent = totalTokens ? `Token：${totalTokens.toLocaleString()}` : "";

      appendSentencesToPanes(state.litSentences, litSrcPane, litTgtPane, true, true);
      renderVocabTable();
      showStatus(`文學翻譯完成！共對齊 ${state.litSentences.length} 句、整理 ${state.litVocab.length} 個高中（含）以上單字與片語。`, "is-ok");
    } catch (err) {
      showStatus(err.message || "翻譯失敗。", "is-err");
    } finally {
      btnLitTranslate.disabled = false;
    }
  });

  vocabLevelFilter.addEventListener("change", renderVocabTable);
  btnExportVocab.addEventListener("click", exportVocabCsvClientSide);

  // Paper 模式：選檔與拖曳 PDF
  async function handlePdfFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      showStatus("請選擇或拖曳副檔名為 .pdf 的論文檔案。", "is-err");
      return;
    }
    showStatus(`正在瀏覽器本地以 pdf.js 解析「${file.name}」⋯⋯`, "is-info");
    try {
      const data = await extractPdfFileInBrowser(file);
      applyLoadedPdf(data);
    } catch (err) {
      showStatus(err.message || "解析 PDF 失敗。", "is-err");
    }
  }

  btnPickPdf.addEventListener("click", (e) => {
    e.stopPropagation();
    pdfFileInput.click();
  });
  pdfDropzone.addEventListener("click", () => pdfFileInput.click());
  pdfDropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pdfFileInput.click();
    }
  });
  pdfFileInput.addEventListener("change", () => {
    if (pdfFileInput.files && pdfFileInput.files[0]) {
      handlePdfFile(pdfFileInput.files[0]);
      pdfFileInput.value = "";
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
    if (file) handlePdfFile(file);
  });

  // Paper 分段翻譯
  btnPaperTranslate.addEventListener("click", async () => {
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

        let res;
        try {
          res = await apiTranslatePaperChunk(state.paperChunks[i], nextId, model);
        } catch (err) {
          showStatus(`第 ${i + 1} 段翻譯失敗：${err.message || "未知錯誤"}`, "is-err");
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

  btnPaperSummarize.addEventListener("click", async () => {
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
      const res = await apiSummarizePaper(state.paperFullText, model);
      state.paperSummary = res.summary;
      renderPaperSummary(state.paperSummary);
      showStatus("論文摘要生成完成！現在可點擊「匯出 ① 摘要精讀版 PDF」。", "is-ok");
    } catch (err) {
      showStatus(err.message || "生成摘要失敗。", "is-err");
    } finally {
      btnPaperSummarize.disabled = false;
    }
  });

  btnToggleSummary.addEventListener("click", () => {
    const collapsed = paperSummaryBody.classList.toggle("hidden");
    btnToggleSummary.textContent = collapsed ? "展開" : "收合";
  });

  btnExportSummaryPdf.addEventListener("click", exportSummaryViaPrint);
  btnExportTransPdf.addEventListener("click", () => exportTranslationViaPrint(transPdfLayout.value));

  // ==================== 初始化 ====================

  function initApp() {
    attachHoverSync(litSrcPane, litTgtPane);
    attachHoverSync(paperSrcPane, paperTgtPane);
    setEmptyPane(litSrcPane, "貼上原文或上傳書頁圖片，再點擊「開始文學翻譯與抽單字」。");
    setEmptyPane(litTgtPane, "譯文與雙關譯註會顯示於此。");
    setEmptyPane(paperSrcPane, "拖曳或選擇 .pdf 論文檔後，原文會顯示於此。");
    setEmptyPane(paperTgtPane, "論文忠實翻譯會逐段即時顯示於此。");
    renderVocabTable();

    const savedKey = readStorage(STORAGE_KEYS.apiKey, "");
    state.hasApiKey = Boolean(savedKey);
    state.apiKeyMasked = maskApiKey(savedKey);
    updateApiKeyBadge();

    const savedModel = readStorage(STORAGE_KEYS.model, "");
    state.selectedModel = savedModel;
    if (savedModel) modelCustom.value = savedModel;

    applyTheme(readStorage(STORAGE_KEYS.theme, "light"));
    applyLayoutPrefs(
      readStorage(STORAGE_KEYS.layoutMode, "split"),
      readStorage(STORAGE_KEYS.splitRatio, 50),
      readStorage(STORAGE_KEYS.fontSize, 16)
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp);
  } else {
    initApp();
  }
})();
