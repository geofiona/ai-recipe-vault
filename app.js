(() => {
  "use strict";

  const STORAGE_KEYS = {
    RECIPES: "ai_recipe_vault_recipes_v1",
    API_KEY: "ai_recipe_vault_api_key_v1",
    SYNC_CODE: "ai_recipe_vault_sync_code_v1",
    SYNC_UPDATED_AT: "ai_recipe_vault_sync_updated_at_v1",
    VIEW_MODE: "ai_recipe_vault_view_mode_v1",
    IMPORT_TOKEN: "ai_recipe_vault_import_token_v1",
  };

  const DEFAULT_API_KEY = "你的_GEMINI_API_KEY";
  const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];
  const MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB（瀏覽器直傳 Gemini 穩定上限）
  const MAX_IMAGE_COUNT = 6;

  const SYSTEM_PROMPT =
    "你是一位專業台灣家常菜主廚。請忠實分析以下食譜連結、影片、截圖或貼文，以繁體中文與台灣習慣用語回傳純 JSON，包含：name（料理名稱）、mainIngredient（主要食材，用頓號分隔）、sideIngredient（配料與辛香料，若無填無）、sauce（醬汁與調味料比例，請忠實記錄影片或原文比例；僅在原文完全未寫明時補充台灣常見做法並標註【AI建議】）、steps（料理步驟陣列，依序忠實整理影片或原文中真正出現的製作步驟，每步驟不含開頭編號；若來源確實完全沒有提供步驟，請勿編造，只回傳單一項目「來源未記載詳細步驟，請點擊觀看原影片」）、platform（自動從網址或內容判斷 YT、FB、IG 或其他）、url（原始連結，無則留空）。";

  const DEFAULT_RECIPES = [
    {
      id: "sample-ginger-pork",
      name: "日式薑汁燒肉",
      mainIngredient: "梅花豬肉片、洋蔥",
      sideIngredient: "老薑泥、高麗菜絲、白芝麻、青蔥",
      sauce: "醬油 2 大匙、味醂 2 大匙、料理米酒 1.5 大匙、砂糖 1 茶匙、薑泥 1 大匙",
      steps: [
        "將洋蔥切絲、高麗菜切細絲泡冰水瀝乾備用，並把所有醬汁與薑泥調勻。",
        "熱鍋放少許油，先將洋蔥絲炒至微軟透出甜味。",
        "放入梅花豬肉片鋪平煎至兩面變色，倒入調好的薑汁醬汁中大火翻炒收汁。",
        "起鍋鋪在高麗菜絲旁，撒上白芝麻與蔥花即可享用。",
      ],
      platform: "YT",
      url: "https://www.youtube.com/results?search_query=%E6%97%A5%E5%BC%8F%E8%96%91%E6%B1%81%E7%87%92%E8%82%89",
      createdAt: "2026-12-01T10:00:00.000Z",
    },
    {
      id: "sample-three-cup-chicken",
      name: "台式三杯雞",
      mainIngredient: "去骨雞腿肉",
      sideIngredient: "老薑片、蒜頭、九層塔、紅辣椒",
      sauce: "黑麻油 2 大匙、醬油膏 1.5 大匙、醬油 1 大匙、料理米酒 3 大匙、冰糖 1 大匙【AI建議】",
      steps: [
        "去骨雞腿肉切適口大塊，乾鍋皮面朝下中火煸出雞油並煎至表皮金黃，先盛出備用。",
        "原鍋轉小火加入黑麻油，放入老薑片慢慢煸至邊緣捲曲，再下蒜頭與辣椒爆香。",
        "倒回雞腿肉，依序加入冰糖、醬油、醬油膏與料理米酒拌炒均勻，蓋鍋中小火燜煮約 6 分鐘至收汁入味。",
        "開蓋轉大火收亮醬汁，關火前拌入大量九層塔快炒 5 秒即可起鍋。",
      ],
      platform: "IG",
      url: "https://www.instagram.com/explore/tags/%E4%B8%89%E6%9D%AF%E9%9B%9E/",
      createdAt: "2026-12-01T09:30:00.000Z",
    },
  ];

  const DEMO_PASTE_TEXT =
    "https://www.facebook.com/share/p/taiwan-tofu-egg\n今天晚餐 10 分鐘上菜！超下飯的「滑蛋嫩豆腐燒豬肉片」：準備梅花豬肉片 200 克、板豆腐 1 盒、雞蛋 2 顆，配料切一點青蔥、蒜末跟紅辣椒。做法：1. 板豆腐切厚片下鍋煎到兩面金黃先盛出。2. 原鍋爆香蒜末與蔥白，下梅花豬肉片炒至變色。3. 放回豆腐，淋上醬油 2 大匙與米酒 1 大匙小火燒 2 分鐘入味。4. 倒入打散的雞蛋液與蔥綠，蓋鍋悶 20 秒滑嫩起鍋！";

  // 應用程式狀態
  const state = {
    recipes: [],
    apiKey: DEFAULT_API_KEY,
    searchQuery: "",
    activeChipId: "all",
    activeChipKeywords: [],
    isAnalyzing: false,
    pendingDeleteId: null,
    pendingImportRecipes: null,
    newlyAddedId: null,
    pendingMedia: [], // { id, kind, name, size, mimeType, base64, previewUrl }
    deferredInstallPrompt: null,
    syncCode: "",
    syncUpdatedAt: "",
    viewMode: "grid",
    cooking: {
      recipeId: null,
      checkedIngredients: new Set(),
      checkedSteps: new Set(),
      wakeLock: null,
    },
  };

  // DOM 參照
  const el = {
    recipeInput: document.getElementById("recipeInput"),
    fillSampleBtn: document.getElementById("fillSampleBtn"),
    clearInputBtn: document.getElementById("clearInputBtn"),
    mediaDropZone: document.getElementById("mediaDropZone"),
    mediaUploadBtn: document.getElementById("mediaUploadBtn"),
    mediaFileInput: document.getElementById("mediaFileInput"),
    clearMediaBtn: document.getElementById("clearMediaBtn"),
    mediaPreviewList: document.getElementById("mediaPreviewList"),
    analyzeBtn: document.getElementById("analyzeBtn"),
    analyzeFeedback: document.getElementById("analyzeFeedback"),

    searchInput: document.getElementById("searchInput"),
    clearSearchBtn: document.getElementById("clearSearchBtn"),
    quickFilterChips: document.getElementById("quickFilterChips"),

    recipeGrid: document.getElementById("recipeGrid"),
    viewModeToggle: document.getElementById("viewModeToggle"),
    resultSummary: document.getElementById("resultSummary"),
    emptyState: document.getElementById("emptyState"),
    emptyTitle: document.getElementById("emptyTitle"),
    emptyDesc: document.getElementById("emptyDesc"),
    resetFilterBtn: document.getElementById("resetFilterBtn"),
    restoreSamplesBtn: document.getElementById("restoreSamplesBtn"),

    installAppBtn: document.getElementById("installAppBtn"),
    installModal: document.getElementById("installModal"),
    installLocalWarning: document.getElementById("installLocalWarning"),
    nativeInstallWrap: document.getElementById("nativeInstallWrap"),
    triggerNativeInstallBtn: document.getElementById("triggerNativeInstallBtn"),

    syncBtn: document.getElementById("syncBtn"),
    syncStatusDot: document.getElementById("syncStatusDot"),
    syncModal: document.getElementById("syncModal"),
    syncCodeInput: document.getElementById("syncCodeInput"),
    generateSyncCodeBtn: document.getElementById("generateSyncCodeBtn"),
    copySyncCodeBtn: document.getElementById("copySyncCodeBtn"),
    syncModalStatusText: document.getElementById("syncModalStatusText"),
    disableSyncBtn: document.getElementById("disableSyncBtn"),
    saveSyncBtn: document.getElementById("saveSyncBtn"),

    museImportBtn: document.getElementById("museImportBtn"),
    musePromptModal: document.getElementById("musePromptModal"),
    museTokenInput: document.getElementById("museTokenInput"),
    toggleMuseTokenBtn: document.getElementById("toggleMuseTokenBtn"),
    musePromptPreview: document.getElementById("musePromptPreview"),
    copyMusePromptBtn: document.getElementById("copyMusePromptBtn"),

    exportBtn: document.getElementById("exportBtn"),
    importBtn: document.getElementById("importBtn"),
    importFileInput: document.getElementById("importFileInput"),

    apiKeyBtn: document.getElementById("apiKeyBtn"),
    apiKeyStatusDot: document.getElementById("apiKeyStatusDot"),
    apiKeyModal: document.getElementById("apiKeyModal"),
    apiKeyInput: document.getElementById("apiKeyInput"),
    toggleKeyVisibilityBtn: document.getElementById("toggleKeyVisibilityBtn"),
    resetApiKeyBtn: document.getElementById("resetApiKeyBtn"),
    saveApiKeyBtn: document.getElementById("saveApiKeyBtn"),
    openKeyGuideFromSettingsBtn: document.getElementById("openKeyGuideFromSettingsBtn"),
    keyGuideModal: document.getElementById("keyGuideModal"),
    keyGuideDoneBtn: document.getElementById("keyGuideDoneBtn"),

    cookingModal: document.getElementById("cookingModal"),
    cookingPlatformBadge: document.getElementById("cookingPlatformBadge"),
    wakeLockBadge: document.getElementById("wakeLockBadge"),
    cookingModalTitle: document.getElementById("cookingModalTitle"),
    resetCookingChecksBtn: document.getElementById("resetCookingChecksBtn"),
    cookingIngredientsChips: document.getElementById("cookingIngredientsChips"),
    cookingSauceWrap: document.getElementById("cookingSauceWrap"),
    cookingProgressText: document.getElementById("cookingProgressText"),
    cookingProgressFill: document.getElementById("cookingProgressFill"),
    cookingStepsList: document.getElementById("cookingStepsList"),
    cookingWatchLink: document.getElementById("cookingWatchLink"),

    deleteModal: document.getElementById("deleteModal"),
    deleteRecipeName: document.getElementById("deleteRecipeName"),
    confirmDeleteBtn: document.getElementById("confirmDeleteBtn"),

    importModal: document.getElementById("importModal"),
    importSummaryText: document.getElementById("importSummaryText"),
    importMergeBtn: document.getElementById("importMergeBtn"),
    importReplaceBtn: document.getElementById("importReplaceBtn"),

    toastContainer: document.getElementById("toastContainer"),
  };

  /* ========================================================================
     PWA 註冊與安裝引導
     ======================================================================== */

  function registerServiceWorker() {
    if (
      "serviceWorker" in navigator &&
      (window.location.protocol === "https:" || window.location.protocol === "http:")
    ) {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // 忽略本機預覽或環境不支援時之註冊錯誤
      });
    }
  }

  function setupPwaInstall() {
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      state.deferredInstallPrompt = event;
      el.installAppBtn.title = "點一下即可安裝到桌面／手機主畫面";
    });

    window.addEventListener("appinstalled", () => {
      state.deferredInstallPrompt = null;
      closeModal(el.installModal);
      showToast("已成功安裝「AI 食譜櫃」到您的裝置！", "success");
    });
  }

  async function triggerNativeInstall() {
    if (!state.deferredInstallPrompt) return;
    const promptEvent = state.deferredInstallPrompt;
    state.deferredInstallPrompt = null;
    promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === "accepted") {
      closeModal(el.installModal);
    }
  }

  function openInstallModal() {
    const isLocalHostOrFile =
      window.location.protocol === "file:" ||
      window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "localhost";

    el.installLocalWarning.hidden = !isLocalHostOrFile;
    el.nativeInstallWrap.hidden = !state.deferredInstallPrompt;
    openModal(el.installModal);
  }

  /* ========================================================================
     資料存取（localStorage）
     ======================================================================== */

  function loadApiKey() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.API_KEY);
      if (saved === null) {
        localStorage.setItem(STORAGE_KEYS.API_KEY, DEFAULT_API_KEY);
        return DEFAULT_API_KEY;
      }
      return saved.trim() || DEFAULT_API_KEY;
    } catch {
      return DEFAULT_API_KEY;
    }
  }

  function saveApiKey(key) {
    const cleanKey = (key || "").trim() || DEFAULT_API_KEY;
    state.apiKey = cleanKey;
    try {
      localStorage.setItem(STORAGE_KEYS.API_KEY, cleanKey);
    } catch {
      showToast("無法寫入瀏覽器 localStorage，請確認未開啟無痕封鎖。", "error");
    }
    updateApiKeyStatusUI();
  }

  function loadRecipes() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.RECIPES);
      if (raw === null) {
        const seeded = DEFAULT_RECIPES.map((item) => ({ ...item, steps: [...item.steps] }));
        localStorage.setItem(STORAGE_KEYS.RECIPES, JSON.stringify(seeded));
        return seeded;
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return DEFAULT_RECIPES.map((item) => ({ ...item, steps: [...item.steps] }));
      }
      const defaultById = new Map(DEFAULT_RECIPES.map((item) => [item.id, item]));
      let updatedDefaults = false;
      const loaded = parsed
        .map((item) => {
          const normalized = normalizeRecipe(item);
          if (!normalized) return null;
          if (!normalized.steps.length && defaultById.has(normalized.id)) {
            normalized.steps = [...defaultById.get(normalized.id).steps];
            updatedDefaults = true;
          }
          return normalized;
        })
        .filter(Boolean);
      if (updatedDefaults) {
        localStorage.setItem(STORAGE_KEYS.RECIPES, JSON.stringify(loaded));
      }
      return loaded;
    } catch {
      return DEFAULT_RECIPES.map((item) => ({ ...item, steps: [...item.steps] }));
    }
  }

  function saveRecipes(skipCloudPush = false) {
    try {
      localStorage.setItem(STORAGE_KEYS.RECIPES, JSON.stringify(state.recipes));
    } catch {
      showToast("儲存食譜至 localStorage 時發生錯誤，請檢查瀏覽器空間。", "error");
    }
    if (!skipCloudPush && state.syncCode) {
      pushSyncToServer(true);
    }
  }

  /* ========================================================================
     跨裝置雲端同步（同步碼）
     ======================================================================== */

  function loadSyncConfig() {
    try {
      state.syncCode = (localStorage.getItem(STORAGE_KEYS.SYNC_CODE) || "").trim();
      state.syncUpdatedAt = localStorage.getItem(STORAGE_KEYS.SYNC_UPDATED_AT) || "";
    } catch {
      state.syncCode = "";
      state.syncUpdatedAt = "";
    }
  }

  function saveSyncConfig(code, updatedAt = "") {
    state.syncCode = (code || "").trim();
    state.syncUpdatedAt = updatedAt || "";
    try {
      if (state.syncCode) {
        localStorage.setItem(STORAGE_KEYS.SYNC_CODE, state.syncCode);
        localStorage.setItem(STORAGE_KEYS.SYNC_UPDATED_AT, state.syncUpdatedAt);
      } else {
        localStorage.removeItem(STORAGE_KEYS.SYNC_CODE);
        localStorage.removeItem(STORAGE_KEYS.SYNC_UPDATED_AT);
      }
    } catch {
      // ignore storage errors
    }
    updateSyncStatusUI();
  }

  function updateSyncStatusUI() {
    const active = Boolean(state.syncCode);
    el.syncStatusDot.classList.toggle("is-ready", active);
    el.syncBtn.title = active
      ? `已開啟雲端同步（同步碼：${state.syncCode}）`
      : "設定同步碼，讓電腦與手機自動同步食譜";
  }

  function generateRandomSyncCode() {
    const num = Math.floor(1000 + Math.random() * 9000);
    return `kitchen-${num}`;
  }

  function mergeRecipeLists(primaryList, secondaryList) {
    const seen = new Set();
    const merged = [];
    for (const item of [...primaryList, ...secondaryList]) {
      const normalized = normalizeRecipe(item);
      if (!normalized) continue;
      const sig = `${normalized.name.trim()}|${normalized.url.trim()}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      merged.push(normalized);
    }
    return merged;
  }

  async function pushSyncToServer(silent = true) {
    if (!state.syncCode || window.location.protocol === "file:") return false;
    try {
      const res = await fetch("./api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: state.syncCode, recipes: state.recipes }),
      });
      if (!res.ok) {
        if (!silent) {
          const err = await res.json().catch(() => ({}));
          showToast(err?.error?.message || "上傳同步失敗，請稍後再試。", "error");
        }
        return false;
      }
      const data = await res.json();
      if (data?.updatedAt) {
        saveSyncConfig(state.syncCode, data.updatedAt);
      }
      return true;
    } catch {
      if (!silent) showToast("無法連線至同步伺服器。", "error");
      return false;
    }
  }

  async function pullSyncFromServer(silent = true) {
    if (!state.syncCode || window.location.protocol === "file:") return false;
    try {
      const res = await fetch(`./api/sync?code=${encodeURIComponent(state.syncCode)}`);
      if (!res.ok) return false;
      const data = await res.json();
      const remoteUpdatedAt = data?.updatedAt || "";
      const remoteList = Array.isArray(data?.recipes)
        ? data.recipes.map((item) => normalizeRecipe(item)).filter(Boolean)
        : [];

      if (remoteUpdatedAt && (!state.syncUpdatedAt || remoteUpdatedAt > state.syncUpdatedAt)) {
        state.recipes = remoteList;
        saveRecipes(true);
        saveSyncConfig(state.syncCode, remoteUpdatedAt);
        renderRecipes();
        if (!silent) {
          showToast(`已從雲端同步最新 ${remoteList.length} 道食譜！`, "success");
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  async function pullImportedRecipesFromServer() {
    if (window.location.protocol === "file:") return false;
    try {
      const res = await fetch("./api/imported-recipes");
      if (!res.ok) return false;
      const data = await res.json();
      const incoming = Array.isArray(data?.recipes)
        ? data.recipes.map((item) => normalizeRecipe(item)).filter(Boolean)
        : [];
      if (!incoming.length) return true;

      const existingUrls = new Set(
        state.recipes.map((r) => String(r.url || "").trim()).filter(Boolean)
      );
      const existingIds = new Set(
        state.recipes.map((r) => String(r.id || "").trim()).filter(Boolean)
      );

      const newAdditions = [];
      for (const recipe of incoming) {
        const cleanUrl = String(recipe.url || "").trim();
        if (cleanUrl && existingUrls.has(cleanUrl)) {
          continue;
        }
        if (cleanUrl) existingUrls.add(cleanUrl);

        const finalRecipe = { ...recipe };
        if (!finalRecipe.id || existingIds.has(finalRecipe.id)) {
          finalRecipe.id = generateId();
        }
        existingIds.add(finalRecipe.id);
        newAdditions.push(finalRecipe);
      }

      if (newAdditions.length > 0) {
        state.recipes = [...newAdditions, ...state.recipes];
        saveRecipes();
        renderRecipes();
        showToast(`已自動匯入 ${newAdditions.length} 道新食譜！`, "success");
      }
      return true;
    } catch {
      return false;
    }
  }

  function openSyncModal() {
    el.syncCodeInput.value = state.syncCode;
    el.disableSyncBtn.hidden = !state.syncCode;
    el.syncModalStatusText.textContent = state.syncCode
      ? `目前已連線同步碼「${state.syncCode}」，電腦與手機新增／刪除都會自動同步。`
      : "目前尚未開啟雲端同步（食譜僅儲存在本機裝置）。";
    openModal(el.syncModal);
    window.setTimeout(() => {
      el.syncCodeInput.focus();
      if (!el.syncCodeInput.value) {
        el.syncCodeInput.select();
      }
    }, 30);
  }

  async function handleSaveSyncClick() {
    if (window.location.protocol === "file:") {
      showToast("本機檔案（file://）無法連線雲端同步，請用網頁網址開啟。", "error");
      return;
    }

    const code = el.syncCodeInput.value.trim();
    if (code.length < 3 || code.length > 50) {
      showToast("同步碼長度請輸入 3 到 50 個字元。", "error");
      el.syncCodeInput.focus();
      return;
    }

    el.saveSyncBtn.disabled = true;
    el.saveSyncBtn.textContent = "同步中...";
    try {
      const getRes = await fetch(`./api/sync?code=${encodeURIComponent(code)}`);
      if (!getRes.ok) {
        const err = await getRes.json().catch(() => ({}));
        throw new Error(err?.error?.message || "同步連線失敗。");
      }
      const remoteData = await getRes.json();
      const remoteRecipes = Array.isArray(remoteData?.recipes)
        ? remoteData.recipes.map((item) => normalizeRecipe(item)).filter(Boolean)
        : [];

      // 合併兩端食譜（雲端優先，保留本機不重複的食譜）
      const merged = mergeRecipeLists(remoteRecipes, state.recipes);
      state.recipes = merged;
      saveRecipes(true);

      const postRes = await fetch("./api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, recipes: merged }),
      });
      if (!postRes.ok) {
        const err = await postRes.json().catch(() => ({}));
        throw new Error(err?.error?.message || "儲存雲端食譜失敗。");
      }
      const postData = await postRes.json();
      saveSyncConfig(code, postData?.updatedAt || new Date().toISOString());
      renderRecipes();
      closeModal(el.syncModal);
      showToast(`已開啟同步（同步碼：${code}），目前共 ${merged.length} 道食譜！`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "同步失敗，請稍後再試。", "error");
    } finally {
      el.saveSyncBtn.disabled = false;
      el.saveSyncBtn.textContent = "開啟並立即同步";
    }
  }

  /* ========================================================================
     工具函式：資料正規化、平台偵測、多媒體處理與關鍵字高亮
     ======================================================================== */

  function generateId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function formatFileSize(bytes) {
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function extractFirstUrl(text) {
    if (!text) return "";
    const fullMatch = text.match(/https?:\/\/[^\s"'<>()]+/i);
    if (fullMatch) {
      return fullMatch[0].replace(/[.,;!?，。！？）)]+$/, "");
    }
    const bareMatch = text.match(
      /(?:^|[\s(（])((?:www\.|m\.)?(?:youtube\.com|youtu\.be|facebook\.com|fb\.watch|fb\.com|instagram\.com|instagr\.am)\/[^\s"'<>()]+)/i
    );
    if (bareMatch) {
      return `https://${bareMatch[1].replace(/[.,;!?，。！？）)]+$/, "")}`;
    }
    return "";
  }

  function extractYouTubeInfo(text) {
    if (!text) return null;
    const candidates = [];
    const fullMatches = text.match(/https?:\/\/[^\s"'<>()]+/gi) || [];
    candidates.push(...fullMatches);

    const bareMatches =
      text.match(/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\/[^\s"'<>()]+/gi) || [];
    bareMatches.forEach((item) => candidates.push(`https://${item}`));

    for (const rawCandidate of candidates) {
      const cleaned = rawCandidate.replace(/[.,;!?，。！？）)]+$/, "");
      let parsed;
      try {
        parsed = new URL(cleaned);
      } catch {
        continue;
      }

      const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
      let videoId = "";

      if (host === "youtu.be") {
        videoId = parsed.pathname.split("/").filter(Boolean)[0] || "";
      } else if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
        const segments = parsed.pathname.split("/").filter(Boolean);
        if (parsed.pathname === "/watch") {
          videoId = parsed.searchParams.get("v") || "";
        } else if (
          segments.length >= 2 &&
          ["shorts", "embed", "live", "v"].includes(segments[0].toLowerCase())
        ) {
          videoId = segments[1];
        }
      }

      if (videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
        return {
          videoId,
          originalUrl: parsed.href,
          watchUrl: `https://www.youtube.com/watch?v=${videoId}`,
        };
      }
    }

    return null;
  }

  function detectPlatformFromUrl(url, fallbackText = "") {
    const target = `${url || ""} ${fallbackText || ""}`.toLowerCase();
    if (/(youtube\.com|youtu\.be)/i.test(target)) return "YT";
    if (/(facebook\.com|fb\.watch|fb\.com)/i.test(target)) return "FB";
    if (/(instagram\.com|instagr\.am)/i.test(target)) return "IG";
    return "其他";
  }

  function normalizePlatform(value, url, rawText = "") {
    const cleaned = String(value || "").trim().toUpperCase();
    if (cleaned === "YT" || cleaned === "YOUTUBE") return "YT";
    if (cleaned === "FB" || cleaned === "FACEBOOK") return "FB";
    if (cleaned === "IG" || cleaned === "INSTAGRAM") return "IG";
    if (cleaned === "其他" || cleaned === "OTHER") {
      return detectPlatformFromUrl(url, rawText);
    }
    return detectPlatformFromUrl(url, rawText);
  }

  function sanitizeHttpUrl(url) {
    const trimmed = String(url || "").trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
      return "";
    } catch {
      return "";
    }
  }

  function normalizeSteps(stepsValue) {
    let list = [];
    if (Array.isArray(stepsValue)) {
      list = stepsValue.map((s) => String(s || "").trim());
    } else if (typeof stepsValue === "string" && stepsValue.trim()) {
      list = stepsValue.split(/\r?\n+/).map((s) => s.trim());
    }
    return list
      .map((s) => s.replace(/^(?:步驟\s*)?\d+[.、)）:\s]+/, "").trim())
      .filter(Boolean);
  }

  function normalizeRecipe(item, fallbackRawInput = "") {
    if (!item || typeof item !== "object") return null;
    const extractedUrl = sanitizeHttpUrl(item.url) || sanitizeHttpUrl(extractFirstUrl(fallbackRawInput));
    const name = String(item.name || "").trim();
    if (!name) return null;

    return {
      id: String(item.id || generateId()),
      name,
      mainIngredient: String(item.mainIngredient || "未標註").trim() || "未標註",
      sideIngredient: String(item.sideIngredient || "無").trim() || "無",
      sauce: String(item.sauce || "依個人口味調整【AI建議】").trim() || "依個人口味調整【AI建議】",
      steps: normalizeSteps(item.steps),
      platform: normalizePlatform(item.platform, extractedUrl, fallbackRawInput),
      url: extractedUrl,
      createdAt: item.createdAt || new Date().toISOString(),
    };
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function getSearchTerms(query) {
    return query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  function highlightText(text, terms) {
    const safe = escapeHtml(text);
    if (!terms.length) return safe;
    const pattern = terms.map(escapeRegExp).join("|");
    if (!pattern) return safe;
    const regex = new RegExp(`(${pattern})`, "gi");
    return safe.replace(regex, '<mark class="search-hit">$1</mark>');
  }

  function getPlatformDisplayName(platform) {
    switch (platform) {
      case "YT":
        return "YouTube";
      case "FB":
        return "Facebook";
      case "IG":
        return "Instagram";
      default:
        return "其他來源";
    }
  }

  /* ========================================================================
     多模態影片與截圖上傳處理
     ======================================================================== */

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const commaIdx = result.indexOf(",");
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(new Error("讀取檔案失敗"));
      reader.readAsDataURL(file);
    });
  }

  function compressImageToJpegBase64(file, maxDimension = 1400, quality = 0.84) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          let { width, height } = img;
          if (width > maxDimension || height > maxDimension) {
            const ratio = Math.min(maxDimension / width, maxDimension / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/jpeg", quality);
          const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
          resolve({ base64, mimeType: "image/jpeg", previewUrl: objectUrl });
        } catch (err) {
          URL.revokeObjectURL(objectUrl);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("圖片無法解碼，請換一張截圖試試。"));
      };
      img.src = objectUrl;
    });
  }

  function clearPendingMedia() {
    state.pendingMedia.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    state.pendingMedia = [];
    renderMediaPreview();
  }

  function removePendingMedia(mediaId) {
    const target = state.pendingMedia.find((item) => item.id === mediaId);
    if (target && target.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
    }
    state.pendingMedia = state.pendingMedia.filter((item) => item.id !== mediaId);
    renderMediaPreview();
  }

  async function addMediaFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    hideAnalyzeFeedback();

    for (const file of files) {
      const isVideo = file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
      const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name);

      if (!isVideo && !isImage) {
        showToast(`不支援的檔案格式：${file.name}`, "error");
        continue;
      }

      if (isVideo) {
        if (file.size > MAX_VIDEO_BYTES) {
          showAnalyzeFeedback(
            `影片「${file.name}」（${formatFileSize(file.size)}）超過瀏覽器直傳上限 20 MB。建議裁剪成 1 分鐘內短片，或改傳 2～6 張重點步驟截圖！`,
            "error"
          );
          continue;
        }
        // 上傳影片時先清除舊附件，一次專注分析一支影片
        clearPendingMedia();
        try {
          const base64 = await readFileAsBase64(file);
          const mimeType = file.type || "video/mp4";
          state.pendingMedia.push({
            id: generateId(),
            kind: "video",
            name: file.name || "食譜短影片.mp4",
            size: file.size,
            mimeType,
            base64,
            previewUrl: "",
          });
          showToast(`已載入短影片「${file.name}」，點按「AI 自動分析並建檔」即可看片轉步驟！`, "success");
        } catch {
          showToast(`讀取影片「${file.name}」時發生錯誤。`, "error");
        }
        break;
      }

      if (isImage) {
        // 若原本有影片，改傳圖片時先移除影片
        if (state.pendingMedia.some((m) => m.kind === "video")) {
          clearPendingMedia();
        }
        if (state.pendingMedia.length >= MAX_IMAGE_COUNT) {
          showToast(`一次最多可上傳 ${MAX_IMAGE_COUNT} 張截圖。`, "info");
          break;
        }
        try {
          const compressed = await compressImageToJpegBase64(file);
          state.pendingMedia.push({
            id: generateId(),
            kind: "image",
            name: file.name || `食譜截圖-${state.pendingMedia.length + 1}.jpg`,
            size: file.size,
            mimeType: compressed.mimeType,
            base64: compressed.base64,
            previewUrl: compressed.previewUrl,
          });
        } catch (err) {
          showToast(err.message || `處理圖片「${file.name}」失敗。`, "error");
        }
      }
    }

    renderMediaPreview();
  }

  function renderMediaPreview() {
    const hasMedia = state.pendingMedia.length > 0;
    el.mediaPreviewList.hidden = !hasMedia;
    el.clearMediaBtn.hidden = !hasMedia;

    if (!hasMedia) {
      el.mediaPreviewList.innerHTML = "";
      return;
    }

    el.mediaPreviewList.innerHTML = state.pendingMedia
      .map((item) => {
        const thumbHtml =
          item.kind === "image"
            ? `<img class="media-thumb" src="${escapeHtml(item.previewUrl)}" alt="${escapeHtml(item.name)}" />`
            : `<div class="media-video-icon" aria-hidden="true">🎬</div>`;

        return `
          <div class="media-chip">
            ${thumbHtml}
            <div class="media-meta">
              <span class="media-name">${escapeHtml(item.name)}</span>
              <span class="media-size">${item.kind === "video" ? "短影片" : "食譜截圖"} · ${formatFileSize(
          item.size
        )}</span>
            </div>
            <button type="button" class="media-remove-btn" data-remove-media="${escapeHtml(
              item.id
            )}" aria-label="移除 ${escapeHtml(item.name)}">&times;</button>
          </div>
        `;
      })
      .join("");
  }

  /* ========================================================================
     Gemini API 呼叫與 JSON 解析
     ======================================================================== */

  function parseJsonSafely(text) {
    const trimmed = String(text || "").trim();
    try {
      return JSON.parse(trimmed);
    } catch {
      const stripped = trimmed
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      return JSON.parse(stripped);
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function isBareSocialVideoUrl(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) return null;
    const withoutUrls = trimmed
      .replace(/https?:\/\/[^\s"'<>()]+/gi, "")
      .replace(/(?:www\.|m\.)?(?:facebook\.com|fb\.watch|fb\.com|instagram\.com|instagr\.am)\/[^\s"'<>()]+/gi, "")
      .trim();
    if (withoutUrls.length >= 4) return null;

    if (/(instagram\.com|instagr\.am)/i.test(trimmed)) return "IG";
    if (/(facebook\.com|fb\.watch|fb\.com)/i.test(trimmed)) return "FB";
    return null;
  }

  function extractSocialVideoUrl(text) {
    const firstUrl = extractFirstUrl(text);
    if (!firstUrl) return null;
    const platform = detectPlatformFromUrl(firstUrl);
    if (platform === "IG" || platform === "FB") {
      return { url: firstUrl, platform };
    }
    return null;
  }

  async function analyzeSocialVideoWithBackend(videoUrl) {
    const apiKey = state.apiKey.trim();
    if (!apiKey || apiKey === DEFAULT_API_KEY) {
      throw new Error(
        "請先點擊右上角「API Key 設定」按鈕，填入您有效的 Google Gemini API Key 後再進行 AI 分析。"
      );
    }

    if (window.location.protocol === "file:") {
      throw new Error(
        "目前是以本機檔案（file://）開啟，無法連線後端抓取 IG / FB 影片。請透過伺服器網址開啟，或改用下方「截圖或影片檔」分析！"
      );
    }

    let response;
    try {
      response = await fetch("./api/analyze-video", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-gemini-key": apiKey,
        },
        body: JSON.stringify({ url: videoUrl }),
      });
    } catch {
      throw new Error(
        "無法連線到雲端影片分析伺服器，請確認網路連線或改用「截圖或影片檔」分析。"
      );
    }

    if (response.status === 404 || response.status === 405) {
      throw new Error(
        "目前的靜態網頁伺服器尚未啟用 IG / FB 影片分析後端（/api/analyze-video），請改用截圖或貼文文字，或啟動雲端後端伺服器。"
      );
    }

    let data = {};
    try {
      data = await response.json();
    } catch {
      // 忽略非 JSON 回應
    }

    if (!response.ok) {
      const msg = data?.error?.message || `影片分析失敗（HTTP ${response.status}）。`;
      throw new Error(msg);
    }

    const normalized = normalizeRecipe(data?.recipe, videoUrl);
    if (!normalized) {
      throw new Error("伺服器未回傳有效的食譜資料，請稍後再試。");
    }

    return { recipe: normalized, cached: Boolean(data?.cached) };
  }

  async function callGeminiModel(modelName, apiKey, payload) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(
      apiKey
    )}`;

    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (response.ok) {
        return response.json();
      }

      let apiMsg = "";
      try {
        const errData = await response.json();
        apiMsg = errData?.error?.message || "";
      } catch {
        // 忽略非 JSON 回應
      }

      const isTransient = response.status === 503 || response.status === 500;
      if (isTransient && attempt < maxRetries) {
        showAnalyzeFeedback(
          `Google Gemini 伺服器目前較忙碌（HTTP ${response.status}），正在自動重試第 ${attempt + 1} 次...`,
          "info"
        );
        await sleep((attempt + 1) * 2200);
        continue;
      }

      const error = new Error(apiMsg || `HTTP ${response.status}`);
      error.status = response.status;
      error.apiMsg = apiMsg;
      error.isModelUnavailable =
        response.status === 404 ||
        /no longer available|not found|not supported for generateContent/i.test(apiMsg);
      throw error;
    }
  }

  async function analyzeRecipeWithGemini(rawText, ytInfo = null, mediaItems = []) {
    const apiKey = state.apiKey.trim();
    if (!apiKey || apiKey === DEFAULT_API_KEY) {
      throw new Error(
        "請先點擊右上角「API Key 設定」按鈕，填入您有效的 Google Gemini API Key 後再進行 AI 分析。"
      );
    }

    const userParts = [];

    if (mediaItems.length > 0) {
      mediaItems.forEach((item) => {
        userParts.push({
          inline_data: {
            mime_type: item.mimeType,
            data: item.base64,
          },
        });
      });

      const hasVideo = mediaItems.some((m) => m.kind === "video");
      const mediaDesc = hasVideo
        ? "我上傳的這部料理短影片（請仔細觀看畫面、字幕並聽語音解說）"
        : `我上傳的這 ${mediaItems.length} 張食譜截圖／照片`;
      const extraText = rawText
        ? `\n使用者同時附上的文字／原連結如下（請保留原網址並正確判斷平台）：\n${rawText}`
        : "";

      userParts.push({
        text: `請仔細分析${mediaDesc}，忠實整理出裡面「真正出現的」料理名稱、主要食材、配料辛香料、醬汁調味料比例，以及依序條列的實際料理製作步驟。請勿編造來源中沒有提到的做法。${extraText}`,
      });
    } else if (ytInfo) {
      userParts.push({
        file_data: {
          file_uri: ytInfo.watchUrl,
        },
      });
      userParts.push({
        text: `請直接觀看這部 YouTube 影片的畫面、字幕與語音內容，忠實整理出影片裡「真正出現的」料理名稱、主要食材、配料辛香料、醬汁調味料比例，以及依序條列的實際料理製作步驟。原始網址為：${ytInfo.originalUrl}\n使用者輸入內容如下：\n${rawText}`,
      });
    } else {
      userParts.push({ text: rawText });
    }

    const payload = {
      systemInstruction: {
        parts: [{ text: SYSTEM_PROMPT }],
      },
      contents: [
        {
          role: "user",
          parts: userParts,
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING" },
            mainIngredient: { type: "STRING" },
            sideIngredient: { type: "STRING" },
            sauce: { type: "STRING" },
            steps: {
              type: "ARRAY",
              items: { type: "STRING" },
            },
            platform: { type: "STRING", enum: ["YT", "FB", "IG", "其他"] },
            url: { type: "STRING" },
          },
          required: ["name", "mainIngredient", "sideIngredient", "sauce", "steps", "platform", "url"],
        },
      },
    };

    let data = null;
    let lastError = null;

    for (const modelName of GEMINI_MODELS) {
      try {
        data = await callGeminiModel(modelName, apiKey, payload);
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        if (err.isModelUnavailable) {
          continue;
        }
        break;
      }
    }

    if (lastError) {
      const status = lastError.status || 0;
      const apiMsg = lastError.apiMsg || lastError.message || "";

      const isKeyError =
        /api[\s_-]?key|permission|unauthenticated|invalid argument.*key/i.test(apiMsg) ||
        status === 401;

      if (isKeyError) {
        throw new Error(`API Key 無效或權限不足（HTTP ${status}）。${apiMsg ? `詳細訊息：${apiMsg}` : ""}`);
      }
      if (lastError.isModelUnavailable) {
        throw new Error(`目前指定的 Gemini 模型無法使用（HTTP ${status}）。詳細訊息：${apiMsg}`);
      }
      if (ytInfo && mediaItems.length === 0 && (status === 400 || status === 403 || status === 404)) {
        throw new Error(
          `無法直接讀取這部 YouTube 影片（可能是私人、未公開、受年齡限制或網址不完整）。請確認影片為公開狀態，或將影片說明欄的食譜文字連同網址一起貼上。${
            apiMsg ? `（詳細訊息：${apiMsg}）` : ""
          }`
        );
      }
      if (status === 400 || status === 403) {
        throw new Error(`請求失敗（HTTP ${status}）。${apiMsg ? `詳細訊息：${apiMsg}` : ""}`);
      }
      if (status === 429) {
        throw new Error("目前 Gemini API 呼叫次數已達配額上限，請稍候再試。");
      }
      if (status === 503) {
        throw new Error(
          "Google Gemini 伺服器目前使用量尖峰、暫時較忙碌（HTTP 503），請等待約 10～30 秒後再點一次「AI 自動分析並建檔」。"
        );
      }
      throw new Error(`呼叫 Gemini API 失敗${status ? `（HTTP ${status}）` : ""}。${apiMsg}`);
    }

    const candidateText = data?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("")
      .trim();

    if (!candidateText) {
      throw new Error("Gemini API 未回傳有效內容，請確認貼文、影片或截圖是否清晰後再試一次。");
    }

    let parsed;
    try {
      parsed = parseJsonSafely(candidateText);
    } catch {
      throw new Error("AI 回傳的格式無法解析為 JSON，請重新點擊分析。");
    }

    const recipeData = Array.isArray(parsed) ? parsed[0] : parsed;
    if (ytInfo) {
      if (!sanitizeHttpUrl(recipeData.url)) {
        recipeData.url = ytInfo.originalUrl;
      }
      recipeData.platform = "YT";
    }

    const normalized = normalizeRecipe(recipeData, rawText);
    if (!normalized) {
      throw new Error("AI 無法從內容中辨識出料理名稱，請補充更多食譜資訊後再試。");
    }

    return normalized;
  }

  /* ========================================================================
     專注下廚模式（Cooking Mode + 螢幕常亮 Wake Lock）
     ======================================================================== */

  async function requestScreenWakeLock() {
    if (!("wakeLock" in navigator) || typeof navigator.wakeLock.request !== "function") {
      el.wakeLockBadge.textContent = "一般顯示模式";
      el.wakeLockBadge.classList.remove("is-active");
      return;
    }

    try {
      state.cooking.wakeLock = await navigator.wakeLock.request("screen");
      el.wakeLockBadge.textContent = "● 螢幕常亮中（不自動休眠）";
      el.wakeLockBadge.classList.add("is-active");
      state.cooking.wakeLock.addEventListener("release", () => {
        if (!el.cookingModal.hidden) {
          el.wakeLockBadge.textContent = "螢幕常亮已暫停";
          el.wakeLockBadge.classList.remove("is-active");
        }
      });
    } catch {
      el.wakeLockBadge.textContent = "一般顯示模式";
      el.wakeLockBadge.classList.remove("is-active");
    }
  }

  function releaseScreenWakeLock() {
    if (state.cooking.wakeLock) {
      state.cooking.wakeLock.release().catch(() => {});
      state.cooking.wakeLock = null;
    }
  }

  function splitIngredientTokens(text) {
    return String(text || "")
      .split(/[、,，\n]+/)
      .map((s) => s.trim())
      .filter((s) => s && s !== "無" && s !== "未標註");
  }

  function renderCookingModalContent() {
    const recipe = state.recipes.find((r) => r.id === state.cooking.recipeId);
    if (!recipe) return;

    el.cookingModalTitle.textContent = recipe.name;
    el.cookingPlatformBadge.textContent = recipe.platform;
    el.cookingPlatformBadge.dataset.platform = recipe.platform;

    // 備料清單籌碼
    const mainTokens = splitIngredientTokens(recipe.mainIngredient).map((name) => ({
      key: `main:${name}`,
      label: name,
      isMain: true,
    }));
    const sideTokens = splitIngredientTokens(recipe.sideIngredient).map((name) => ({
      key: `side:${name}`,
      label: name,
      isMain: false,
    }));
    const allTokens = [...mainTokens, ...sideTokens];

    el.cookingIngredientsChips.innerHTML = allTokens.length
      ? allTokens
          .map((item) => {
            const checked = state.cooking.checkedIngredients.has(item.key);
            return `
              <button
                type="button"
                class="prep-chip${item.isMain ? " is-main" : ""}${checked ? " is-checked" : ""}"
                data-toggle-ingredient="${escapeHtml(item.key)}"
                aria-pressed="${String(checked)}"
              >
                <span>${checked ? "✓" : "○"}</span>
                <span>${escapeHtml(item.label)}</span>
              </button>
            `;
          })
          .join("")
      : `<span class="steps-empty-note">無特別標註食材</span>`;

    // 醬汁配方
    el.cookingSauceWrap.innerHTML = renderSauceContent(recipe.sauce, []);

    // 逐步驟清單與進度條
    const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
    const total = steps.length;
    const doneCount = steps.filter((_, idx) => state.cooking.checkedSteps.has(idx)).length;
    const nextIdx = steps.findIndex((_, idx) => !state.cooking.checkedSteps.has(idx));

    el.cookingProgressText.textContent = total > 0 ? `已完成 ${doneCount} / ${total} 步` : "尚無步驟";
    el.cookingProgressFill.style.width = total > 0 ? `${Math.round((doneCount / total) * 100)}%` : "0%";

    if (!total) {
      el.cookingStepsList.innerHTML = `<li class="steps-empty-note">這道食譜尚未收錄文字步驟，可點擊下方「觀看原影片」查看做法。</li>`;
    } else {
      el.cookingStepsList.innerHTML = steps
        .map((step, idx) => {
          const isDone = state.cooking.checkedSteps.has(idx);
          const isCurrent = !isDone && idx === nextIdx;
          const cleanStep = step.replace(/【AI建議】/g, "").trim();
          const hasAi = step.includes("【AI建議】");

          return `
            <li>
              <button
                type="button"
                class="cooking-step-btn${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}"
                data-toggle-step="${idx}"
                aria-pressed="${String(isDone)}"
              >
                <span class="cooking-step-num">${isDone ? "✓" : idx + 1}</span>
                <span class="cooking-step-text">${escapeHtml(cleanStep || step)}${
                  hasAi ? ' <span class="ai-suggest-pill">AI 建議</span>' : ""
                }</span>
              </button>
            </li>
          `;
        })
        .join("");
    }

    if (recipe.url) {
      el.cookingWatchLink.href = recipe.url;
      el.cookingWatchLink.hidden = false;
    } else {
      el.cookingWatchLink.hidden = true;
    }
  }

  function openCookingModal(recipeId) {
    const recipe = state.recipes.find((r) => r.id === recipeId);
    if (!recipe) return;

    if (state.cooking.recipeId !== recipeId) {
      state.cooking.recipeId = recipeId;
      state.cooking.checkedIngredients = new Set();
      state.cooking.checkedSteps = new Set();
    }

    renderCookingModalContent();
    openModal(el.cookingModal);
    requestScreenWakeLock();
  }

  /* ========================================================================
     UI 渲染與互動更新
     ======================================================================== */

  function updateApiKeyStatusUI() {
    const isConfigured = Boolean(state.apiKey && state.apiKey !== DEFAULT_API_KEY);
    el.apiKeyStatusDot.classList.toggle("is-ready", isConfigured);
    el.apiKeyBtn.title = isConfigured
      ? "已設定自訂 Gemini API Key（點擊修改）"
      : "目前為預設範例金鑰，點擊設定您的 Gemini API Key";
  }

  function setAnalyzeLoading(loading, mode = "text") {
    state.isAnalyzing = loading;
    el.analyzeBtn.disabled = loading;
    el.analyzeBtn.classList.toggle("is-loading", loading);
    const labelEl = el.analyzeBtn.querySelector(".btn-label");
    if (labelEl) {
      if (!loading) {
        labelEl.textContent = "✨ AI 自動分析並建檔";
      } else if (mode === "video") {
        labelEl.textContent = "AI 主廚看片轉文字中...";
      } else if (mode === "image") {
        labelEl.textContent = "AI 主廚看圖辨識中...";
      } else {
        labelEl.textContent = "AI 主廚解析中，請稍候...";
      }
    }
  }

  function showAnalyzeFeedback(message, type = "info") {
    el.analyzeFeedback.textContent = message;
    el.analyzeFeedback.className = `feedback-banner is-${type}`;
    el.analyzeFeedback.hidden = false;
  }

  function hideAnalyzeFeedback() {
    el.analyzeFeedback.hidden = true;
    el.analyzeFeedback.textContent = "";
  }

  function showToast(message, type = "info") {
    const toast = document.createElement("div");
    toast.className = `toast is-${type}`;
    toast.textContent = message;
    el.toastContainer.appendChild(toast);

    window.setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "opacity 0.2s ease, transform 0.2s ease";
      window.setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  function filterRecipes() {
    if (state.activeChipId === "egg") {
      return state.recipes.filter((recipe) => {
        const cleaned = `${recipe.name} ${recipe.mainIngredient}`
          .replace(/雞蛋豆腐|蛋白質/g, "")
          .toLowerCase();
        return cleaned.includes("蛋");
      });
    }

    if (state.activeChipKeywords.length > 0) {
      return state.recipes.filter((recipe) => {
        const searchable = [
          recipe.name,
          recipe.mainIngredient,
          recipe.sideIngredient,
          recipe.sauce,
        ]
          .join(" ")
          .toLowerCase();
        return state.activeChipKeywords.some((kw) => searchable.includes(kw.toLowerCase()));
      });
    }

    const terms = getSearchTerms(state.searchQuery);
    if (!terms.length) return state.recipes;

    return state.recipes.filter((recipe) => {
      const searchable = [
        recipe.name,
        recipe.mainIngredient,
        recipe.sideIngredient,
        recipe.sauce,
        recipe.platform,
        getPlatformDisplayName(recipe.platform),
      ]
        .join(" ")
        .toLowerCase();

      return terms.every((term) => searchable.includes(term));
    });
  }

  function renderSauceContent(sauceText, terms) {
    const hasAiSuggestion = sauceText.includes("【AI建議】");
    const cleanedText = sauceText.replace(/【AI建議】/g, "").trim();
    const highlighted = highlightText(cleanedText || sauceText, terms);

    return `
      <div class="sauce-box">
        <div class="sauce-header">
          <span class="sauce-title">醬汁與調味配方</span>
          ${hasAiSuggestion ? '<span class="ai-suggest-pill">AI 建議比例</span>' : ""}
        </div>
        <p class="sauce-content">${highlighted}</p>
      </div>
    `;
  }

  function renderStepsContent(steps, terms) {
    const stepList = Array.isArray(steps) ? steps : [];
    if (!stepList.length) {
      return `
        <div class="steps-empty">
          <span class="steps-title">料理步驟</span>
          <p class="steps-empty-note">舊版建檔尚未含步驟，重新貼上連結或影片分析即可補齊完整步驟。</p>
        </div>
      `;
    }

    const itemsHtml = stepList
      .map((step, index) => {
        const hasAi = step.includes("【AI建議】");
        const cleanStep = step.replace(/【AI建議】/g, "").trim();
        return `
          <li class="step-item">
            <span class="step-index">${index + 1}</span>
            <span class="step-text">${highlightText(cleanStep || step, terms)}${
              hasAi ? ' <span class="ai-suggest-pill">AI 建議</span>' : ""
            }</span>
          </li>
        `;
      })
      .join("");

    return `
      <details class="steps-box" open>
        <summary class="steps-summary">
          <span class="steps-title">料理步驟（共 ${stepList.length} 步）</span>
          <span class="steps-toggle-hint" aria-hidden="true">收合／展開</span>
        </summary>
        <ol class="steps-list">
          ${itemsHtml}
        </ol>
      </details>
    `;
  }

  function loadViewMode() {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.VIEW_MODE);
      return saved === "detail" ? "detail" : "grid";
    } catch {
      return "grid";
    }
  }

  function setViewMode(mode) {
    state.viewMode = mode === "detail" ? "detail" : "grid";
    try {
      localStorage.setItem(STORAGE_KEYS.VIEW_MODE, state.viewMode);
    } catch {
      // ignore storage errors
    }
    renderRecipes();
  }

  function getCompactSearchMatchHint(recipe, terms) {
    if (!terms.length) return "";
    const inNameOrMain = terms.every((t) =>
      `${recipe.name} ${recipe.mainIngredient}`.toLowerCase().includes(t)
    );
    if (inNameOrMain) return "";

    const sideLower = String(recipe.sideIngredient || "").toLowerCase();
    if (terms.some((t) => sideLower.includes(t))) {
      return `<div class="compact-match-hint"><span class="compact-match-label">配料命中</span>${highlightText(
        recipe.sideIngredient,
        terms
      )}</div>`;
    }

    const sauceLower = String(recipe.sauce || "").toLowerCase();
    if (terms.some((t) => sauceLower.includes(t))) {
      return `<div class="compact-match-hint"><span class="compact-match-label">醬汁命中</span>${highlightText(
        recipe.sauce.replace(/【AI建議】/g, "").trim(),
        terms
      )}</div>`;
    }

    return "";
  }

  function getDishIllustrationSvg(recipe) {
    const text = `${recipe.name} ${recipe.mainIngredient}`.toLowerCase();
    const uid = String(recipe.id || "0").replace(/[^a-z0-9]/gi, "").slice(-6) || "0";

    // 1. 海鮮（水彩手繪鮮蝦＋檸檬片＋香草）
    if (/(蝦|魚|蛤|卷|透抽|鮭|海鮮)/.test(text)) {
      return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="wc-shrimp-${uid}" cx="45%" cy="40%" r="60%">
            <stop offset="0%" stop-color="#F79B6C" stop-opacity="0.72"/>
            <stop offset="60%" stop-color="#E4633E" stop-opacity="0.58"/>
            <stop offset="100%" stop-color="#C94628" stop-opacity="0.32"/>
          </radialGradient>
          <radialGradient id="wc-lemon-${uid}" cx="50%" cy="50%" r="55%">
            <stop offset="0%" stop-color="#FCE588" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="#E8B938" stop-opacity="0.48"/>
          </radialGradient>
        </defs>
        <!-- 柔和背景水彩暈染 -->
        <ellipse cx="48" cy="50" rx="34" ry="28" fill="#F6E5C8" fill-opacity="0.45"/>
        <!-- 檸檬切片 -->
        <circle cx="28" cy="30" r="13" fill="url(#wc-lemon-${uid})" stroke="#B98A1F" stroke-width="1.3"/>
        <circle cx="28" cy="30" r="9.5" fill="none" stroke="#FFF9DE" stroke-width="1.1" stroke-dasharray="2 1.5"/>
        <path d="M28 20V40M18 30H38M21 23L35 37M35 23L21 37" stroke="#FFF8D6" stroke-width="1.1" opacity="0.85"/>
        <!-- 香草葉 -->
        <path d="M24 58C18 52 19 43 26 42C30 46 30 55 24 58Z" fill="#7CA862" fill-opacity="0.52" stroke="#476D35" stroke-width="1.2"/>
        <!-- 鮮蝦水彩主體 -->
        <path d="M30 62C28 45 40 28 58 29C68 30 74 37 70 45C66 52 57 49 52 54C47 59 53 66 47 71C40 76 31 71 30 62Z" fill="url(#wc-shrimp-${uid})" stroke="#9D3B1D" stroke-width="1.5" stroke-linejoin="round"/>
        <!-- 蝦殼節紋 -->
        <path d="M40 42C44 44 47 47 49 51M47 35C52 38 55 41 56 46M56 32C60 35 63 39 63 44" stroke="#B64926" stroke-width="1.15" stroke-linecap="round" opacity="0.72"/>
        <!-- 蝦尾與鬚 -->
        <path d="M47 71L54 78M46 72L44 80" stroke="#9D3B1D" stroke-width="1.35" stroke-linecap="round"/>
        <path d="M70 36C76 31 82 29 86 25M71 40C78 38 83 37 88 35" stroke="#9D3B1D" stroke-width="1.2" stroke-linecap="round"/>
        <circle cx="63" cy="36" r="1.8" fill="#3B2416"/>
        <circle cx="62.4" cy="35.4" r="0.6" fill="#FFFFFF"/>
      </svg>`;
    }

    // 2. 蛋料理／布丁（水彩手繪荷包蛋＋小番茄＋蔥花）
    if (/(蛋|布丁)/.test(text.replace(/雞蛋豆腐/g, ""))) {
      return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="wc-yolk-${uid}" cx="40%" cy="38%" r="62%">
            <stop offset="0%" stop-color="#FFE169" stop-opacity="0.92"/>
            <stop offset="55%" stop-color="#F5A623" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="#D97214" stop-opacity="0.65"/>
          </radialGradient>
        </defs>
        <ellipse cx="48" cy="52" rx="34" ry="27" fill="#F2E6D0" fill-opacity="0.45"/>
        <!-- 小番茄水彩 -->
        <circle cx="26" cy="31" r="10.5" fill="#E65D40" fill-opacity="0.62" stroke="#A6341C" stroke-width="1.3"/>
        <path d="M26 20C24 17 21 17 19 19M26 20C28 16 31 17 32 19M26 20V15" stroke="#476D35" stroke-width="1.3" stroke-linecap="round"/>
        <path d="M21 28C22 25 24 23 27 23" stroke="#FFF8F2" stroke-width="1.3" stroke-linecap="round" opacity="0.75"/>
        <!-- 蛋白不規則水彩輪廓 -->
        <path d="M24 58C20 46 28 33 43 32C55 31 63 26 72 34C80 41 79 59 69 67C59 75 29 73 24 58Z" fill="#FFFDF7" fill-opacity="0.92" stroke="#CBB38A" stroke-width="1.5"/>
        <path d="M30 62C37 68 57 69 66 63" stroke="#E8D8BC" stroke-width="2.2" stroke-linecap="round" opacity="0.65"/>
        <!-- 蛋黃水彩暈染 -->
        <circle cx="50" cy="51" r="13.5" fill="url(#wc-yolk-${uid})" stroke="#C77312" stroke-width="1.4"/>
        <path d="M44 45C46 42 49 41 52 42" stroke="#FFFBE6" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>
        <!-- 青蔥圈點綴 -->
        <circle cx="67" cy="40" r="3.2" fill="#6FA453" fill-opacity="0.6" stroke="#3F6B2D" stroke-width="1.1"/>
        <circle cx="35" cy="44" r="2.6" fill="#6FA453" fill-opacity="0.55" stroke="#3F6B2D" stroke-width="1.1"/>
      </svg>`;
    }

    // 3. 雞肉／雞腿（水彩手繪醬烤大雞腿＋九層塔葉）
    if (/(雞|鴨)/.test(text.replace(/雞蛋/g, ""))) {
      return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="wc-drum-${uid}" cx="38%" cy="35%" r="65%">
            <stop offset="0%" stop-color="#F2B263" stop-opacity="0.85"/>
            <stop offset="55%" stop-color="#D97832" stop-opacity="0.78"/>
            <stop offset="100%" stop-color="#9B4116" stop-opacity="0.62"/>
          </radialGradient>
        </defs>
        <ellipse cx="48" cy="52" rx="34" ry="26" fill="#F3E4CA" fill-opacity="0.45"/>
        <!-- 九層塔葉 -->
        <path d="M58 64C58 53 68 46 77 50C81 58 74 68 64 69C60 69 58 67 58 64Z" fill="#6AA154" fill-opacity="0.58" stroke="#3A6630" stroke-width="1.35"/>
        <path d="M62 66C66 60 70 55 75 52" stroke="#3A6630" stroke-width="1.1" stroke-linecap="round"/>
        <path d="M51 30C55 21 65 18 71 23C73 30 66 37 57 36C53 36 51 33 51 30Z" fill="#82B366" fill-opacity="0.52" stroke="#3A6630" stroke-width="1.3"/>
        <!-- 雞腿骨頭 -->
        <path d="M36 60L22 74" stroke="#E8D8BF" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M36 60L22 74" stroke="#8C6D4B" stroke-width="1.4" stroke-linecap="round" opacity="0.5"/>
        <circle cx="19" cy="73" r="4" fill="#FAF2E4" stroke="#9B7B56" stroke-width="1.3"/>
        <circle cx="24" cy="77" r="4" fill="#FAF2E4" stroke="#9B7B56" stroke-width="1.3"/>
        <!-- 雞腿肉身水彩 -->
        <path d="M32 54C22 44 26 26 40 21C53 17 66 26 64 40C62 50 51 54 44 59L37 64C34 61 33 58 32 54Z" fill="url(#wc-drum-${uid})" stroke="#8C3914" stroke-width="1.5" stroke-linejoin="round"/>
        <!-- 焦香脆皮高光與芝麻 -->
        <path d="M36 31C41 26 48 25 53 27" stroke="#FFE9C2" stroke-width="2.2" stroke-linecap="round" opacity="0.78"/>
        <circle cx="48" cy="36" r="1.2" fill="#FFF2D6"/>
        <circle cx="53" cy="41" r="1.2" fill="#FFF2D6"/>
        <circle cx="42" cy="43" r="1.1" fill="#FFF2D6"/>
      </svg>`;
    }

    // 4. 牛肉／牛小排（水彩手繪厚切牛排＋迷迭香＋蒜瓣）
    if (/(牛)/.test(text)) {
      return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="wc-beef-${uid}" cx="42%" cy="42%" r="62%">
            <stop offset="0%" stop-color="#D9654C" stop-opacity="0.78"/>
            <stop offset="60%" stop-color="#A83A26" stop-opacity="0.72"/>
            <stop offset="100%" stop-color="#742416" stop-opacity="0.55"/>
          </radialGradient>
        </defs>
        <ellipse cx="48" cy="52" rx="34" ry="26" fill="#EFE0CC" fill-opacity="0.45"/>
        <!-- 牛排厚切側面陰影 -->
        <path d="M22 50C22 61 33 70 49 70C65 70 76 62 76 50V56C76 67 65 75 49 75C33 75 22 67 22 56V50Z" fill="#7D2B1B" fill-opacity="0.55" stroke="#5C1E12" stroke-width="1.3"/>
        <!-- 牛排水彩切面 -->
        <path d="M22 48C21 35 32 27 46 28C60 29 74 33 76 46C77 57 65 66 49 66C34 66 23 59 22 48Z" fill="url(#wc-beef-${uid})" stroke="#6B2214" stroke-width="1.5"/>
        <!-- 大理石紋油花 -->
        <path d="M32 42C38 38 44 40 48 45M45 35C52 35 58 38 62 43M35 53C42 50 50 52 56 57" stroke="#FAE7D6" stroke-width="1.7" stroke-linecap="round" opacity="0.82"/>
        <!-- 迷迭香葉枝 -->
        <path d="M56 26C62 22 70 19 78 18" stroke="#456E37" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M61 23L59 17M66 21L65 15M71 19L72 14M64 23L68 27M70 20L74 24" stroke="#5E8E49" stroke-width="1.6" stroke-linecap="round"/>
        <!-- 蒜頭瓣 -->
        <path d="M27 72C22 72 19 68 21 63C23 58 27 55 29 52C31 55 35 58 36 64C37 69 32 72 27 72Z" fill="#FAF0DC" stroke="#9B7E58" stroke-width="1.3"/>
      </svg>`;
    }

    // 5. 豬肉／排骨／五花（水彩手繪五花肉層次＋青蔥）
    if (/(豬|排骨|小排|肉片|五花|松阪|肉絲)/.test(text)) {
      return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="wc-pork-${uid}" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#F29E82" stop-opacity="0.72"/>
            <stop offset="50%" stop-color="#DF6D4F" stop-opacity="0.68"/>
            <stop offset="100%" stop-color="#BA462B" stop-opacity="0.58"/>
          </linearGradient>
        </defs>
        <ellipse cx="48" cy="52" rx="34" ry="26" fill="#F3E5CE" fill-opacity="0.45"/>
        <!-- 五花肉排主體 -->
        <path d="M22 44C21 33 32 26 48 27C63 28 73 35 72 47C71 59 61 67 45 66C30 65 23 55 22 44Z" fill="url(#wc-pork-${uid})" stroke="#943820" stroke-width="1.5"/>
        <!-- 分層油脂紋理（瘦肉與白脂交錯） -->
        <path d="M26 41C36 37 52 38 66 44" stroke="#FFF4E6" stroke-width="4.2" stroke-linecap="round" opacity="0.86"/>
        <path d="M26 51C38 48 53 49 67 54" stroke="#FCEBD4" stroke-width="3.6" stroke-linecap="round" opacity="0.8"/>
        <path d="M26 41C36 37 52 38 66 44" stroke="#D8A786" stroke-width="1" stroke-linecap="round" opacity="0.5"/>
        <!-- 青蔥段 -->
        <path d="M56 26L74 16" stroke="#4D8047" stroke-width="3.6" stroke-linecap="round" opacity="0.8"/>
        <path d="M62 30L79 22" stroke="#6FA363" stroke-width="3" stroke-linecap="round" opacity="0.8"/>
        <circle cx="30" cy="68" r="5" fill="#F2D194" fill-opacity="0.65" stroke="#B2843C" stroke-width="1.2"/>
      </svg>`;
    }

    // 6. 麵食／湯麵（水彩手繪青瓷麵碗＋拉麵＋半熟蛋＋筷子）
    if (/(麵|粉|冬粉)/.test(text)) {
      return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="wc-bowl-${uid}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#DCE4C9" stop-opacity="0.85"/>
            <stop offset="100%" stop-color="#9EB180" stop-opacity="0.68"/>
          </linearGradient>
        </defs>
        <ellipse cx="48" cy="54" rx="34" ry="26" fill="#EFE7D3" fill-opacity="0.45"/>
        <!-- 筷子 -->
        <path d="M54 34L82 18" stroke="#8C6239" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M56 38L84 24" stroke="#8C6239" stroke-width="2.4" stroke-linecap="round"/>
        <!-- 麵條與半熟蛋 -->
        <path d="M28 45C32 37 40 37 44 45M40 45C44 37 52 37 56 45M52 45C56 38 63 38 66 45" stroke="#E2AD46" stroke-width="2.6" stroke-linecap="round"/>
        <ellipse cx="36" cy="41" rx="7" ry="5" fill="#FFFDF8" stroke="#CBB38A" stroke-width="1.2"/>
        <circle cx="36" cy="41" r="3" fill="#F29E26"/>
        <!-- 青菜葉 -->
        <path d="M55 42C57 35 64 33 68 38C66 43 60 45 55 42Z" fill="#6FA355" fill-opacity="0.65" stroke="#3F6B2D" stroke-width="1.2"/>
        <!-- 陶瓷麵碗水彩 -->
        <path d="M20 46H76C76 63 63 74 48 74C33 74 20 63 20 46Z" fill="url(#wc-bowl-${uid})" stroke="#5C6E45" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M36 74H60" stroke="#5C6E45" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M26 53H70" stroke="#FAFBF6" stroke-width="1.4" stroke-linecap="round" opacity="0.6"/>
      </svg>`;
    }

    // 7. 蔬食／豆腐／高麗菜／蘿蔔等家常料理（水彩手繪高麗菜＋牛番茄＋嫩豆腐）
    return `<svg viewBox="0 0 96 96" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="wc-cab-${uid}" cx="40%" cy="38%" r="62%">
          <stop offset="0%" stop-color="#A8CE86" stop-opacity="0.72"/>
          <stop offset="65%" stop-color="#6EA058" stop-opacity="0.62"/>
          <stop offset="100%" stop-color="#48753A" stop-opacity="0.45"/>
        </radialGradient>
      </defs>
      <ellipse cx="48" cy="52" rx="34" ry="26" fill="#EDEAD5" fill-opacity="0.5"/>
      <!-- 高麗菜水彩葉球 -->
      <circle cx="39" cy="48" r="19" fill="url(#wc-cab-${uid})" stroke="#3F6B33" stroke-width="1.45"/>
      <path d="M39 65C39 51 41 39 45 30M39 49C32 45 27 43 22 43M39 43C46 39 51 37 56 37" stroke="#3F6B33" stroke-width="1.2" stroke-linecap="round" opacity="0.72"/>
      <!-- 牛番茄 -->
      <circle cx="66" cy="42" r="11" fill="#E65F40" fill-opacity="0.65" stroke="#A6341C" stroke-width="1.35"/>
      <path d="M66 31C64 28 61 28 59 30M66 31C68 27 71 28 72 30M66 31V26" stroke="#476D35" stroke-width="1.3" stroke-linecap="round"/>
      <!-- 嫩豆腐塊 -->
      <rect x="49" y="51" width="24" height="19" rx="3.5" fill="#FFFDF7" stroke="#C9B28B" stroke-width="1.45"/>
      <path d="M53 56H69" stroke="#EAE0CC" stroke-width="1.4" stroke-linecap="round"/>
    </svg>`;
  }

  function createCompactRecipeCardHTML(recipe, terms, index = 0) {
    const isNew = recipe.id === state.newlyAddedId;
    const stepCount = Array.isArray(recipe.steps) ? recipe.steps.length : 0;
    const hasAiSauce = recipe.sauce.includes("【AI建議】");
    const matchHintHtml = getCompactSearchMatchHint(recipe, terms);
    const dishNo = String(index + 1).padStart(2, "0");
    const illusHtml = getDishIllustrationSvg(recipe);

    const watchBtnHtml = recipe.url
      ? `<a class="btn btn-watch btn-icon-only" href="${escapeHtml(recipe.url)}" target="_blank" rel="noopener noreferrer" title="觀看原影片" aria-label="觀看原影片">
           <svg class="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
             <path d="M8 6.5L14 10L8 13.5V6.5Z" fill="currentColor" />
             <rect x="2.5" y="4" width="15" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
           </svg>
         </a>`
      : "";

    return `
      <article class="recipe-card${isNew ? " is-newly-added" : ""}" data-platform="${escapeHtml(
        recipe.platform
      )}" data-id="${escapeHtml(recipe.id)}">
        <div class="card-body" data-action="cook" data-id="${escapeHtml(recipe.id)}" title="點擊查看完整食材、醬汁與料理步驟">
          <div class="card-top">
            <div class="card-title-group">
              <span class="dish-index-tag">第 ${dishNo} 道</span>
              <h3 class="recipe-name">${highlightText(recipe.name, terms)}</h3>
            </div>
            <div class="card-top-right">
              <span class="platform-badge" data-platform="${escapeHtml(recipe.platform)}" title="${escapeHtml(
                getPlatformDisplayName(recipe.platform)
              )}">${escapeHtml(recipe.platform)}</span>
              <div class="dish-illus">${illusHtml}</div>
            </div>
          </div>

          <div class="compact-ingredients">
            <span class="compact-ingredients-label">主食材</span>${highlightText(recipe.mainIngredient, terms)}
          </div>
          ${matchHintHtml}

          <div class="compact-meta-row">
            <span class="compact-pill">${stepCount > 0 ? `${stepCount} 步驟` : "無步驟"}</span>
            <span>${hasAiSauce ? "含 AI 建議醬汁" : "含醬汁配方"}</span>
          </div>
        </div>

        <div class="card-footer">
          <div class="card-footer-left">
            <button type="button" class="btn btn-cook" data-action="cook" data-id="${escapeHtml(recipe.id)}">
              <span>看做法／煮菜</span>
            </button>
            ${watchBtnHtml}
          </div>
          <button type="button" class="btn btn-delete btn-icon-only" data-action="delete" data-id="${escapeHtml(
            recipe.id
          )}" title="刪除食譜" aria-label="刪除 ${escapeHtml(recipe.name)}">
            <svg class="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M4.5 6H15.5M8 6V4.5C8 3.95 8.45 3.5 9 3.5H11C11.55 3.5 12 3.95 12 4.5V6M6 6L6.7 15.2C6.76 16.05 7.47 16.7 8.32 16.7H11.68C12.53 16.7 13.24 16.05 13.3 15.2L14 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </article>
    `;
  }

  function createRecipeCardHTML(recipe, terms, index = 0) {
    const isNew = recipe.id === state.newlyAddedId;
    const dishNo = String(index + 1).padStart(2, "0");
    const illusHtml = getDishIllustrationSvg(recipe);
    const watchBtnHtml = recipe.url
      ? `<a class="btn btn-watch" href="${escapeHtml(recipe.url)}" target="_blank" rel="noopener noreferrer">
           <svg class="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
             <path d="M8 6.5L14 10L8 13.5V6.5Z" fill="currentColor" />
             <rect x="2.5" y="4" width="15" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
           </svg>
           <span>觀看原影片</span>
         </a>`
      : `<span class="btn btn-watch is-disabled" aria-disabled="true">
           <svg class="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
             <path d="M8 6.5L14 10L8 13.5V6.5Z" fill="currentColor" />
             <rect x="2.5" y="4" width="15" height="12" rx="3" stroke="currentColor" stroke-width="1.6" />
           </svg>
           <span>無原始連結</span>
         </span>`;

    return `
      <article class="recipe-card${isNew ? " is-newly-added" : ""}" data-platform="${escapeHtml(
        recipe.platform
      )}" data-id="${escapeHtml(recipe.id)}">
        <div class="card-body">
          <div class="card-top">
            <div class="card-title-group">
              <span class="dish-index-tag">第 ${dishNo} 道</span>
              <h3 class="recipe-name">${highlightText(recipe.name, terms)}</h3>
            </div>
            <div class="card-top-right">
              <span class="platform-badge" data-platform="${escapeHtml(recipe.platform)}" title="${escapeHtml(
                getPlatformDisplayName(recipe.platform)
              )}">${escapeHtml(recipe.platform)}</span>
              <div class="dish-illus">${illusHtml}</div>
            </div>
          </div>

          <div class="ingredients-block">
            <div class="ingredient-row">
              <span class="ingredient-label">主要食材</span>
              <span class="ingredient-value is-main">${highlightText(recipe.mainIngredient, terms)}</span>
            </div>
            <div class="ingredient-row">
              <span class="ingredient-label is-side">配料辛香</span>
              <span class="ingredient-value">${highlightText(recipe.sideIngredient, terms)}</span>
            </div>
          </div>

          ${renderSauceContent(recipe.sauce, terms)}
          ${renderStepsContent(recipe.steps, terms)}
        </div>

        <div class="card-footer">
          <div class="card-footer-left">
            <button type="button" class="btn btn-cook" data-action="cook" data-id="${escapeHtml(recipe.id)}">
              <span>開始料理</span>
            </button>
            ${watchBtnHtml}
          </div>
          <button type="button" class="btn btn-delete" data-action="delete" data-id="${escapeHtml(recipe.id)}">
            <svg class="btn-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M4.5 6H15.5M8 6V4.5C8 3.95 8.45 3.5 9 3.5H11C11.55 3.5 12 3.95 12 4.5V6M6 6L6.7 15.2C6.76 16.05 7.47 16.7 8.32 16.7H11.68C12.53 16.7 13.24 16.05 13.3 15.2L14 6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>刪除</span>
          </button>
        </div>
      </article>
    `;
  }

  function syncQuickFilterChipsUI() {
    const chips = el.quickFilterChips.querySelectorAll(".filter-chip");
    const trimmed = state.searchQuery.trim();

    chips.forEach((chip) => {
      const chipId = chip.dataset.chipId;
      const chipFilter = chip.dataset.filter || "";
      let isActive = false;

      if (trimmed === "" && chipId === "all") {
        isActive = true;
      } else if (state.activeChipId && state.activeChipId === chipId && trimmed === chipFilter) {
        isActive = true;
      } else if (trimmed !== "" && chipFilter !== "" && trimmed === chipFilter) {
        isActive = true;
      }

      chip.classList.toggle("is-active", isActive);
      chip.setAttribute("aria-pressed", String(isActive));
    });
  }

  function renderRecipes() {
    const filtered = filterRecipes();
    const terms =
      state.activeChipKeywords.length > 0
        ? state.activeChipKeywords
        : getSearchTerms(state.searchQuery);
    const totalCount = state.recipes.length;
    const matchCount = filtered.length;

    el.clearSearchBtn.hidden = state.searchQuery.length === 0;
    syncQuickFilterChipsUI();

    const isCompact = state.viewMode === "grid";
    el.recipeGrid.classList.toggle("is-compact-grid", isCompact);
    el.viewModeToggle.querySelectorAll(".view-toggle-btn").forEach((btn) => {
      const active = btn.dataset.view === state.viewMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    if (totalCount === 0) {
      el.resultSummary.textContent = "目前尚未收錄任何食譜";
    } else if (terms.length > 0) {
      el.resultSummary.textContent = `找到 ${matchCount} / ${totalCount} 道符合「${state.searchQuery.trim()}」的食譜`;
    } else {
      el.resultSummary.textContent = `共收錄 ${totalCount} 道家常食譜`;
    }

    if (matchCount === 0) {
      el.recipeGrid.innerHTML = "";
      el.emptyState.hidden = false;

      if (totalCount === 0) {
        el.emptyTitle.textContent = "食譜櫃目前空空的";
        el.emptyDesc.textContent = "可以在上方貼上食譜連結或上傳短影片由 AI 自動建檔，或先載入預設範例體驗搜尋。";
        el.resetFilterBtn.hidden = true;
        el.restoreSamplesBtn.hidden = false;
      } else {
        el.emptyTitle.textContent = `找不到包含「${state.searchQuery.trim()}」的食譜`;
        el.emptyDesc.textContent = "試試看換個食材關鍵字，或點選上方「全部顯示」查看所有收藏食譜。";
        el.resetFilterBtn.hidden = false;
        el.restoreSamplesBtn.hidden = true;
      }
      return;
    }

    el.emptyState.hidden = true;
    el.recipeGrid.innerHTML = filtered
      .map((recipe, idx) =>
        isCompact
          ? createCompactRecipeCardHTML(recipe, terms, idx)
          : createRecipeCardHTML(recipe, terms, idx)
      )
      .join("");
    state.newlyAddedId = null;
  }

  /* ========================================================================
     彈窗控制
     ======================================================================== */

  function getAllModals() {
    return [el.apiKeyModal, el.keyGuideModal, el.syncModal, el.musePromptModal, el.deleteModal, el.importModal, el.cookingModal, el.installModal];
  }

  function openModal(modalEl) {
    modalEl.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModal(modalEl) {
    modalEl.hidden = true;
    if (modalEl === el.cookingModal) {
      releaseScreenWakeLock();
    }
    const anyOpen = getAllModals().some((m) => !m.hidden);
    if (!anyOpen) {
      document.body.style.overflow = "";
    }
  }

  function openMusePromptModal() {
    let savedToken = "";
    try {
      savedToken = (localStorage.getItem(STORAGE_KEYS.IMPORT_TOKEN) || "").trim();
    } catch {
      savedToken = "";
    }
    el.museTokenInput.value = savedToken;
    el.museTokenInput.type = "password";
    el.toggleMuseTokenBtn.textContent = "顯示";
    updateMusePromptPreview();
    openModal(el.musePromptModal);
  }

  function buildMusePromptText(token) {
    const cleanToken = (token || "").trim() || "<請填入你的 IMPORT_TOKEN>";
    const baseUrl = window.location.origin && window.location.origin.startsWith("http")
      ? window.location.origin
      : "https://ai-recipe-vault.onrender.com";
    return [
      "請把我剛剛整理（或接下來提供的 IG／FB 收藏）食譜，直接透過以下 API 自動匯入到我的「AI 跨平台食譜整合庫」網站：",
      "",
      `POST ${baseUrl}/api/import-recipes`,
      "Headers:",
      `Authorization: Bearer ${cleanToken}`,
      "Content-Type: application/json",
      "",
      "Body JSON 格式（請用台灣繁體中文）：",
      '{',
      '  "recipes": [',
      '    {',
      '      "name": "料理名稱",',
      '      "mainIngredient": "主要食材（用頓號分隔）",',
      '      "sideIngredient": "配料與辛香料（若無填無）",',
      '      "sauce": "醬汁與調味料比例",',
      '      "steps": ["步驟一", "步驟二"],',
      '      "platform": "IG 或 FB 或 YT",',
      '      "url": "https://原始食譜連結"',
      '    }',
      '  ]',
      '}',
      "",
      "送出完成後請告訴我新增了幾道、跳過幾道，我再回網站重新整理即可！",
    ].join("\n");
  }

  function updateMusePromptPreview() {
    el.musePromptPreview.value = buildMusePromptText(el.museTokenInput.value);
  }

  async function copyMusePromptToClipboard() {
    const text = el.musePromptPreview.value;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        el.musePromptPreview.select();
        document.execCommand("copy");
      }
      showToast("已複製給 Muse 的匯入指令！直接貼到 Muse 對話框就能自動匯入。", "success");
    } catch {
      el.musePromptPreview.select();
      showToast("請手動按 Ctrl+C 複製上方指令文字。", "info");
    }
  }

  function openApiKeyModal() {
    el.apiKeyInput.value = state.apiKey;
    el.apiKeyInput.type = "password";
    el.toggleKeyVisibilityBtn.textContent = "顯示";
    openModal(el.apiKeyModal);
    window.setTimeout(() => {
      el.apiKeyInput.focus();
      el.apiKeyInput.select();
    }, 30);
  }

  function openDeleteModal(recipeId) {
    const target = state.recipes.find((r) => r.id === recipeId);
    if (!target) return;
    state.pendingDeleteId = recipeId;
    el.deleteRecipeName.textContent = target.name;
    openModal(el.deleteModal);
  }

  /* ========================================================================
     匯出 JSON 備份與匯入還原
     ======================================================================== */

  function handleExportJson() {
    const payload = {
      app: "AI 跨平台食譜整合庫",
      version: 2,
      exportedAt: new Date().toISOString(),
      recipes: state.recipes,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const now = new Date();
    const dateStamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")}`;

    const link = document.createElement("a");
    link.href = url;
    link.download = `ai-recipes-backup-${dateStamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    showToast(`已匯出 ${state.recipes.length} 道食譜備份檔。`, "success");
  }

  function handleImportFileSelected(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        const rawList = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.recipes)
            ? parsed.recipes
            : null;

        if (!rawList) {
          showToast("匯入失敗：JSON 檔案格式不正確（找不到食譜陣列）。", "error");
          return;
        }

        const validRecipes = rawList.map((item) => normalizeRecipe(item)).filter(Boolean);
        if (!validRecipes.length) {
          showToast("匯入檔案中沒有可用的食譜資料。", "error");
          return;
        }

        state.pendingImportRecipes = validRecipes;
        el.importSummaryText.textContent = `已讀取「${file.name}」，內含 ${validRecipes.length} 道食譜。請選擇要合併匯入或覆蓋還原目前的食譜櫃：`;
        openModal(el.importModal);
      } catch {
        showToast("無法解析此 JSON 檔案，請確認檔案未損毀。", "error");
      }
    };
    reader.onerror = () => {
      showToast("讀取檔案時發生錯誤，請重新選擇備份檔。", "error");
    };
    reader.readAsText(file, "utf-8");
  }

  function applyImport(mode) {
    const incoming = state.pendingImportRecipes;
    if (!incoming || !incoming.length) return;

    if (mode === "replace") {
      state.recipes = incoming;
      saveRecipes();
      renderRecipes();
      showToast(`已覆蓋還原 ${incoming.length} 道食譜。`, "success");
    } else {
      const existingSignatures = new Set(
        state.recipes.map((r) => `${r.name.trim()}|${r.url.trim()}`)
      );
      const uniqueIncoming = incoming.filter((item) => {
        const sig = `${item.name.trim()}|${item.url.trim()}`;
        if (existingSignatures.has(sig)) return false;
        existingSignatures.add(sig);
        return true;
      });

      state.recipes = [...uniqueIncoming, ...state.recipes];
      saveRecipes();
      renderRecipes();
      showToast(
        uniqueIncoming.length > 0
          ? `已成功合併新增 ${uniqueIncoming.length} 道食譜！`
          : "檔案中的食譜皆已存在，未重複新增。",
        "success"
      );
    }

    state.pendingImportRecipes = null;
    closeModal(el.importModal);
  }

  /* ========================================================================
     事件綁定
     ======================================================================== */

  async function handleAnalyzeClick() {
    if (state.isAnalyzing) return;
    hideAnalyzeFeedback();

    const rawText = el.recipeInput.value.trim();
    const mediaItems = [...state.pendingMedia];

    if (!rawText && mediaItems.length === 0) {
      showAnalyzeFeedback(
        "請貼上 YouTube 連結、FB / IG 食譜文字，或點下方按鈕上傳短影片／截圖。",
        "info"
      );
      el.recipeInput.focus();
      return;
    }

    const socialInfo =
      mediaItems.length === 0 && isBareSocialVideoUrl(rawText)
        ? extractSocialVideoUrl(rawText)
        : null;

    const ytInfo = mediaItems.length === 0 && !socialInfo ? extractYouTubeInfo(rawText) : null;
    const hasUploadedVideo = mediaItems.some((m) => m.kind === "video");
    const hasUploadedImage = mediaItems.some((m) => m.kind === "image");

    const loadingMode = hasUploadedVideo || ytInfo || socialInfo ? "video" : hasUploadedImage ? "image" : "text";
    setAnalyzeLoading(true, loadingMode);

    if (hasUploadedVideo) {
      showAnalyzeFeedback(
        "正在上傳並讓 AI 主廚直接觀看您選取的短影片（畫面、字幕與語音），約需 10～30 秒，請稍候...",
        "info"
      );
    } else if (hasUploadedImage) {
      showAnalyzeFeedback(
        `AI 主廚正在辨識您上傳的 ${mediaItems.length} 張食譜截圖並整理步驟，請稍候...`,
        "info"
      );
    } else if (socialInfo) {
      const platformName = socialInfo.platform === "IG" ? "Instagram" : "Facebook";
      showAnalyzeFeedback(
        `已偵測到 ${platformName} 影片連結，雲端伺服器正在取得公開影片並交由 AI 看片整理真實步驟（約需 15～35 秒），請稍候...`,
        "info"
      );
    } else if (ytInfo) {
      showAnalyzeFeedback(
        "已偵測到 YouTube 影片連結，AI 主廚正在直接觀看影片畫面與語音並整理真正步驟（約需 10～25 秒），請稍候...",
        "info"
      );
    }

    try {
      let newRecipe;
      let fromCache = false;
      if (socialInfo) {
        const result = await analyzeSocialVideoWithBackend(socialInfo.url);
        newRecipe = result.recipe;
        fromCache = result.cached;
      } else {
        newRecipe = await analyzeRecipeWithGemini(rawText, ytInfo, mediaItems);
      }
      state.recipes.unshift(newRecipe);
      state.newlyAddedId = newRecipe.id;
      saveRecipes();

      if (state.searchQuery.trim() !== "") {
        state.searchQuery = "";
        state.activeChipId = "all";
        state.activeChipKeywords = [];
        el.searchInput.value = "";
      }

      el.recipeInput.value = "";
      clearPendingMedia();
      renderRecipes();
      showAnalyzeFeedback(
        `已完成分析並建檔：「${newRecipe.name}」（${newRecipe.platform}，共整理 ${newRecipe.steps.length} 個步驟${
          fromCache ? "，命中快取秒速完成" : ""
        }）！`,
        "success"
      );
      showToast(`已新增食譜「${newRecipe.name}」`, "success");
    } catch (err) {
      const message = err instanceof Error ? err.message : "AI 解析過程發生未知錯誤，請稍後再試。";
      showAnalyzeFeedback(message, "error");
      if (message.includes("API Key") || message.includes("金鑰")) {
        openApiKeyModal();
      }
    } finally {
      setAnalyzeLoading(false);
    }
  }

  function bindEvents() {
    // AI 分析與輸入操作
    el.analyzeBtn.addEventListener("click", handleAnalyzeClick);

    el.recipeInput.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        handleAnalyzeClick();
      }
    });

    // 支援直接 Ctrl+V 貼上截圖
    document.addEventListener("paste", (event) => {
      const anyModalOpen = getAllModals().some((m) => !m.hidden);
      if (anyModalOpen) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      const imageFiles = [];
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        addMediaFiles(imageFiles);
      }
    });

    // 影片／截圖按鈕、拖曳上傳與預覽移除
    el.mediaUploadBtn.addEventListener("click", () => el.mediaFileInput.click());
    el.mediaFileInput.addEventListener("change", (event) => {
      addMediaFiles(event.target.files);
      event.target.value = "";
    });
    el.clearMediaBtn.addEventListener("click", clearPendingMedia);

    el.mediaPreviewList.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-remove-media]");
      if (!btn) return;
      removePendingMedia(btn.dataset.removeMedia);
    });

    ["dragenter", "dragover"].forEach((evtName) => {
      el.mediaDropZone.addEventListener(evtName, (event) => {
        event.preventDefault();
        el.mediaDropZone.classList.add("is-dragover");
      });
    });

    ["dragleave", "drop"].forEach((evtName) => {
      el.mediaDropZone.addEventListener(evtName, (event) => {
        event.preventDefault();
        el.mediaDropZone.classList.remove("is-dragover");
      });
    });

    el.mediaDropZone.addEventListener("drop", (event) => {
      if (event.dataTransfer?.files?.length) {
        addMediaFiles(event.dataTransfer.files);
      }
    });

    el.fillSampleBtn.addEventListener("click", () => {
      el.recipeInput.value = DEMO_PASTE_TEXT;
      el.recipeInput.focus();
      hideAnalyzeFeedback();
    });

    el.clearInputBtn.addEventListener("click", () => {
      el.recipeInput.value = "";
      clearPendingMedia();
      hideAnalyzeFeedback();
      el.recipeInput.focus();
    });

    // 即時搜尋
    el.searchInput.addEventListener("input", () => {
      state.searchQuery = el.searchInput.value;
      state.activeChipId = state.searchQuery.trim() === "" ? "all" : "";
      state.activeChipKeywords = [];
      renderRecipes();
    });

    el.clearSearchBtn.addEventListener("click", () => {
      state.searchQuery = "";
      state.activeChipId = "all";
      state.activeChipKeywords = [];
      el.searchInput.value = "";
      renderRecipes();
      el.searchInput.focus();
    });

    // 快捷篩選按鈕
    el.quickFilterChips.addEventListener("click", (event) => {
      const chip = event.target.closest(".filter-chip");
      if (!chip) return;

      const filterValue = chip.dataset.filter || "";
      const keywordsRaw = chip.dataset.keywords || "";
      state.activeChipId = chip.dataset.chipId || "all";
      state.activeChipKeywords = keywordsRaw
        ? keywordsRaw.split("|").map((k) => k.trim()).filter(Boolean)
        : [];
      state.searchQuery = filterValue;
      el.searchInput.value = filterValue;
      renderRecipes();
    });

    // 空狀態操作
    el.resetFilterBtn.addEventListener("click", () => {
      state.searchQuery = "";
      state.activeChipId = "all";
      state.activeChipKeywords = [];
      el.searchInput.value = "";
      renderRecipes();
    });

    el.restoreSamplesBtn.addEventListener("click", () => {
      state.recipes = DEFAULT_RECIPES.map((item) => ({
        ...item,
        id: generateId(),
        steps: [...item.steps],
      }));
      saveRecipes();
      renderRecipes();
      showToast("已載入 2 道台灣家常菜範例食譜！", "success");
    });

    // 檢視模式切換（九宮格 / 完整展開）
    el.viewModeToggle.addEventListener("click", (event) => {
      const btn = event.target.closest(".view-toggle-btn");
      if (!btn) return;
      setViewMode(btn.dataset.view);
    });

    // 卡片事件委派（開始料理 / 刪除）
    el.recipeGrid.addEventListener("click", (event) => {
      const deleteBtn = event.target.closest('[data-action="delete"]');
      if (deleteBtn) {
        openDeleteModal(deleteBtn.dataset.id);
        return;
      }
      const cookBtn = event.target.closest('[data-action="cook"]');
      if (cookBtn) {
        openCookingModal(cookBtn.dataset.id);
      }
    });

    // 專注料理模式互動
    el.cookingIngredientsChips.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-toggle-ingredient]");
      if (!chip) return;
      const key = chip.dataset.toggleIngredient;
      if (state.cooking.checkedIngredients.has(key)) {
        state.cooking.checkedIngredients.delete(key);
      } else {
        state.cooking.checkedIngredients.add(key);
      }
      renderCookingModalContent();
    });

    el.cookingStepsList.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-toggle-step]");
      if (!btn) return;
      const idx = Number(btn.dataset.toggleStep);
      if (state.cooking.checkedSteps.has(idx)) {
        state.cooking.checkedSteps.delete(idx);
      } else {
        state.cooking.checkedSteps.add(idx);
      }
      renderCookingModalContent();
    });

    el.resetCookingChecksBtn.addEventListener("click", () => {
      state.cooking.checkedIngredients = new Set();
      state.cooking.checkedSteps = new Set();
      renderCookingModalContent();
    });

    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState === "visible") {
        if (!el.cookingModal.hidden) {
          requestScreenWakeLock();
        }
        if (state.syncCode) {
          await pullSyncFromServer(true);
        }
        await pullImportedRecipesFromServer();
      }
    });

    // 雲端同步設定
    el.syncBtn.addEventListener("click", openSyncModal);
    el.generateSyncCodeBtn.addEventListener("click", () => {
      el.syncCodeInput.value = generateRandomSyncCode();
      el.syncCodeInput.focus();
    });
    el.copySyncCodeBtn.addEventListener("click", async () => {
      const val = el.syncCodeInput.value.trim();
      if (!val) {
        showToast("請先輸入或產生同步碼。", "info");
        return;
      }
      try {
        await navigator.clipboard.writeText(val);
        showToast(`已複製同步碼「${val}」`, "success");
      } catch {
        el.syncCodeInput.select();
        showToast("請手動複製輸入框內的同步碼。", "info");
      }
    });
    el.saveSyncBtn.addEventListener("click", handleSaveSyncClick);
    el.syncCodeInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        el.saveSyncBtn.click();
      }
    });
    el.disableSyncBtn.addEventListener("click", () => {
      saveSyncConfig("", "");
      closeModal(el.syncModal);
      showToast("已停止雲端同步，食譜將僅保留於本機。", "info");
    });

    // 安裝到手機
    el.installAppBtn.addEventListener("click", openInstallModal);
    el.triggerNativeInstallBtn.addEventListener("click", triggerNativeInstall);

    // 刪除確認
    el.confirmDeleteBtn.addEventListener("click", () => {
      if (!state.pendingDeleteId) return;
      const target = state.recipes.find((r) => r.id === state.pendingDeleteId);
      state.recipes = state.recipes.filter((r) => r.id !== state.pendingDeleteId);
      saveRecipes();
      renderRecipes();
      closeModal(el.deleteModal);
      if (target) {
        showToast(`已刪除「${target.name}」`, "info");
      }
      state.pendingDeleteId = null;
    });

    // API Key 設定與金鑰申請教學彈窗
    el.apiKeyBtn.addEventListener("click", openApiKeyModal);

    el.openKeyGuideFromSettingsBtn.addEventListener("click", () => {
      closeModal(el.apiKeyModal);
      openModal(el.keyGuideModal);
    });

    el.keyGuideDoneBtn.addEventListener("click", () => {
      closeModal(el.keyGuideModal);
      openApiKeyModal();
    });

    el.toggleKeyVisibilityBtn.addEventListener("click", () => {
      const isPassword = el.apiKeyInput.type === "password";
      el.apiKeyInput.type = isPassword ? "text" : "password";
      el.toggleKeyVisibilityBtn.textContent = isPassword ? "隱藏" : "顯示";
    });

    el.resetApiKeyBtn.addEventListener("click", () => {
      el.apiKeyInput.value = DEFAULT_API_KEY;
      el.apiKeyInput.focus();
    });

    el.saveApiKeyBtn.addEventListener("click", () => {
      saveApiKey(el.apiKeyInput.value);
      closeModal(el.apiKeyModal);
      showToast(
        state.apiKey === DEFAULT_API_KEY
          ? "已重設為預設範例金鑰。"
          : "Gemini API Key 已儲存至本機瀏覽器！",
        "success"
      );
    });

    el.apiKeyInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        el.saveApiKeyBtn.click();
      }
    });

    // 匯出與匯入 JSON
    el.exportBtn.addEventListener("click", handleExportJson);
    el.importBtn.addEventListener("click", () => el.importFileInput.click());
    el.importFileInput.addEventListener("change", handleImportFileSelected);
    el.importMergeBtn.addEventListener("click", () => applyImport("merge"));
    el.importReplaceBtn.addEventListener("click", () => applyImport("replace"));

    // Muse 一鍵匯入指令
    if (el.museImportBtn) {
      el.museImportBtn.addEventListener("click", openMusePromptModal);
    }
    if (el.museTokenInput) {
      el.museTokenInput.addEventListener("input", () => {
        try {
          const val = el.museTokenInput.value.trim();
          if (val) {
            localStorage.setItem(STORAGE_KEYS.IMPORT_TOKEN, val);
          } else {
            localStorage.removeItem(STORAGE_KEYS.IMPORT_TOKEN);
          }
        } catch {
          // ignore storage errors
        }
        updateMusePromptPreview();
      });
    }
    if (el.toggleMuseTokenBtn) {
      el.toggleMuseTokenBtn.addEventListener("click", () => {
        const isPassword = el.museTokenInput.type === "password";
        el.museTokenInput.type = isPassword ? "text" : "password";
        el.toggleMuseTokenBtn.textContent = isPassword ? "隱藏" : "顯示";
      });
    }
    if (el.copyMusePromptBtn) {
      el.copyMusePromptBtn.addEventListener("click", copyMusePromptToClipboard);
    }

    // 通用彈窗關閉
    document.addEventListener("click", (event) => {
      const closeBtn = event.target.closest("[data-close-modal]");
      if (closeBtn) {
        const modal = document.getElementById(closeBtn.dataset.closeModal);
        if (modal) closeModal(modal);
        return;
      }

      if (event.target.classList.contains("modal-backdrop")) {
        closeModal(event.target);
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        getAllModals().forEach((modal) => {
          if (!modal.hidden) closeModal(modal);
        });
      }
    });
  }

  /* ========================================================================
     初始化
     ======================================================================== */

  async function init() {
    registerServiceWorker();
    setupPwaInstall();
    state.apiKey = loadApiKey();
    state.viewMode = loadViewMode();
    loadSyncConfig();
    state.recipes = loadRecipes();
    updateApiKeyStatusUI();
    updateSyncStatusUI();
    renderRecipes();
    bindEvents();
    if (state.syncCode) {
      await pullSyncFromServer(true);
    }
    await pullImportedRecipesFromServer();
  }

  init();
})();
