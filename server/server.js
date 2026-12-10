/**
 * AI 跨平台食譜整合庫：雲端後端
 *
 * 功能：
 * 1. 提供前端網頁（index.html、styles.css、app.js、PWA 檔案）
 * 2. POST /api/analyze-video：只給 IG / FB 影片連結，伺服器取得公開影片，
 *    交給 Gemini 看畫面、聽語音後回傳食譜 JSON。
 *
 * 安全原則：
 * - 使用者的 Gemini API Key 只透過請求標頭傳入，用完即丟，不寫入記錄、不保存。
 * - 只接受 Instagram / Facebook 網域的連結（避免被拿去抓任意網站）。
 * - 暫存影片分析完立即刪除；上傳到 Gemini 的檔案也會刪除。
 * - 不使用任何 IG / FB 帳號登入。
 */

"use strict";

const http = require("http");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.resolve(__dirname, "..");
const SYNC_DIR = process.env.SYNC_DATA_DIR || path.join(__dirname, "data", "vaults");
const IMPORTED_RECIPES_FILE = path.join(SYNC_DIR, "_imported-recipes.json");
const YTDLP_PATH = process.env.YTDLP_PATH || "yt-dlp";

const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];
const GEMINI_BASE = "https://generativelanguage.googleapis.com";
const INLINE_MAX_BYTES = 18 * 1024 * 1024; // 18MB 以下直接夾帶，超過改用 Files API
const VIDEO_MAX_BYTES = 80 * 1024 * 1024; // 單支影片上限
const DOWNLOAD_TIMEOUT_MS = 120 * 1000;
const MAX_CONCURRENT_JOBS = 2;
const RATE_LIMIT_PER_HOUR = 30;
const IMPORT_RATE_LIMIT_PER_MIN = 10;
const IMPORT_MAX_RECIPES_PER_BATCH = 50;
const IMPORT_MAX_BODY_BYTES = 1024 * 1024; // 1MB
const CACHE_MAX_ENTRIES = 500;

const SYSTEM_PROMPT =
  "你是一位專業台灣家常菜主廚。請忠實分析以下食譜影片，以繁體中文與台灣習慣用語回傳純 JSON，包含：name（料理名稱）、mainIngredient（主要食材，用頓號分隔）、sideIngredient（配料與辛香料，若無填無）、sauce（醬汁與調味料比例，請忠實記錄影片中的比例；僅在影片完全未提及時補充台灣常見做法並標註【AI建議】）、steps（料理步驟陣列，依序忠實整理影片中真正出現的製作步驟，每步驟不含開頭編號；若影片確實沒有呈現步驟，請勿編造，只回傳單一項目「影片未呈現詳細步驟，請點擊觀看原影片」）、platform（YT、FB、IG 或其他）、url（原始連結）。";

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    name: { type: "STRING" },
    mainIngredient: { type: "STRING" },
    sideIngredient: { type: "STRING" },
    sauce: { type: "STRING" },
    steps: { type: "ARRAY", items: { type: "STRING" } },
    platform: { type: "STRING", enum: ["YT", "FB", "IG", "其他"] },
    url: { type: "STRING" },
  },
  required: ["name", "mainIngredient", "sideIngredient", "sauce", "steps", "platform", "url"],
};

const STATIC_FILES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/styles.css", "styles.css"],
  ["/app.js", "app.js"],
  ["/manifest.webmanifest", "manifest.webmanifest"],
  ["/sw.js", "sw.js"],
  ["/icons/icon-192.png", "icons/icon-192.png"],
  ["/icons/icon-512.png", "icons/icon-512.png"],
  ["/icons/apple-touch-icon.png", "icons/apple-touch-icon.png"],
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
};

const TRACKING_PARAMS = [
  "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term",
  "igsh", "igshid", "mibextid", "rdid", "share_url", "si", "dmpr", "avpt", "fbclid",
];

/* ------------------------------------------------------------------------ */
/* 小工具                                                                     */
/* ------------------------------------------------------------------------ */

class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new AppError(413, "BODY_TOO_LARGE", "請求內容過大。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new AppError(400, "BAD_JSON", "請求格式錯誤。"));
      }
    });
    req.on("error", reject);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 只接受 IG / FB 連結，並移除追蹤參數作為快取鍵 */
function normalizeSocialUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new AppError(400, "INVALID_URL", "連結格式不正確。");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new AppError(400, "INVALID_URL", "連結格式不正確。");
  }

  const host = parsed.hostname.toLowerCase().replace(/^(www|m|web)\./, "");
  let platform = null;
  if (host === "instagram.com" || host === "instagr.am") platform = "IG";
  if (host === "facebook.com" || host === "fb.watch" || host === "fb.com") platform = "FB";
  if (!platform) {
    throw new AppError(400, "UNSUPPORTED_URL", "目前只支援 Instagram 與 Facebook 影片連結。");
  }

  parsed.protocol = "https:";
  parsed.hash = "";
  TRACKING_PARAMS.forEach((p) => parsed.searchParams.delete(p));
  if (platform === "IG") {
    parsed.search = "";
    parsed.hostname = "www.instagram.com";
  }
  return { url: parsed.href, platform };
}

/* ------------------------------------------------------------------------ */
/* 快取、同時工作數與頻率限制                                                     */
/* ------------------------------------------------------------------------ */

const resultCache = new Map(); // normalizedUrl -> recipe
function cacheGet(key) {
  if (!resultCache.has(key)) return null;
  const value = resultCache.get(key);
  resultCache.delete(key);
  resultCache.set(key, value); // 移到最新
  return value;
}
function cacheSet(key, value) {
  resultCache.set(key, value);
  while (resultCache.size > CACHE_MAX_ENTRIES) {
    resultCache.delete(resultCache.keys().next().value);
  }
}

const inFlight = new Map(); // normalizedUrl -> Promise（同一支影片同時被貼上時只分析一次）
let runningJobs = 0;
const jobQueue = [];
function acquireJobSlot() {
  if (runningJobs < MAX_CONCURRENT_JOBS) {
    runningJobs++;
    return Promise.resolve();
  }
  return new Promise((resolve) => jobQueue.push(resolve));
}
function releaseJobSlot() {
  const next = jobQueue.shift();
  if (next) next();
  else runningJobs--;
}

const rateBuckets = new Map(); // ip -> [timestamps]
function checkRateLimit(ip) {
  const now = Date.now();
  const recent = (rateBuckets.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  if (recent.length >= RATE_LIMIT_PER_HOUR) {
    throw new AppError(429, "RATE_LIMITED", "這個網路一小時內分析太多次了，請稍後再試。");
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
}

/* ------------------------------------------------------------------------ */
/* 取得公開影片（yt-dlp，不登入）                                                 */
/* ------------------------------------------------------------------------ */

function fetchPublicVideo(videoUrl) {
  return new Promise((resolve, reject) => {
    const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-"));
    const outTemplate = path.join(jobDir, "%(playlist_index|1)s.%(ext)s");
    const args = [
      "--ignore-errors",
      "--playlist-items", "1-3",
      "--no-warnings",
      "--no-progress",
      "--quiet",
      "--write-info-json",
      "-f", "b[ext=mp4][acodec!=none][height<=720]/b[acodec!=none][height<=720]/b[ext=mp4]/b",
      "--max-filesize", String(VIDEO_MAX_BYTES),
      "-o", outTemplate,
      videoUrl,
    ];

    const child = spawn(YTDLP_PATH, args, { windowsHide: true });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      reject(new AppError(504, "FETCH_TIMEOUT", "取得影片逾時，請稍後再試。"));
    }, DOWNLOAD_TIMEOUT_MS);

    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", () => {
      clearTimeout(timer);
      fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      reject(new AppError(500, "FETCHER_MISSING", "伺服器缺少影片擷取工具，請聯絡網站管理者。"));
    });
    child.on("close", async (code) => {
      clearTimeout(timer);
      try {
        const entries = (await fsp.readdir(jobDir)).sort();
        const videoNames = entries.filter((name) => /\.(mp4|webm|mkv|mov)$/i.test(name));
        if (videoNames.length === 0) {
          await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
          reject(classifyFetchError(stderr));
          return;
        }

        const videoFiles = [];
        for (const name of videoNames) {
          const filePath = path.join(jobDir, name);
          const stat = await fsp.stat(filePath);
          videoFiles.push({
            filePath,
            size: stat.size,
            mimeType: name.toLowerCase().endsWith(".webm") ? "video/webm" : "video/mp4",
          });
        }

        let caption = "";
        let uploader = "";
        const infoNames = entries.filter((name) => name.endsWith(".info.json"));
        for (const infoName of infoNames) {
          try {
            const info = JSON.parse(await fsp.readFile(path.join(jobDir, infoName), "utf8"));
            if (!caption && info.description) caption = String(info.description).slice(0, 4000);
            if (!uploader && (info.uploader || info.channel)) {
              uploader = String(info.uploader || info.channel);
            }
          } catch {
            // 忽略單一 info.json 解析失敗
          }
        }

        resolve({ jobDir, videoFiles, caption, uploader });
      } catch {
        await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
        reject(
          code !== 0
            ? classifyFetchError(stderr)
            : new AppError(502, "FETCH_FAILED", "影片取得失敗，請確認連結是公開影片。")
        );
      }
    });
  });
}

function classifyFetchError(stderr) {
  const msg = String(stderr || "");
  if (/login|log in|cookies|rate-limit|rate limit|429/i.test(msg)) {
    return new AppError(
      422,
      "PLATFORM_BLOCKED",
      "平台暫時要求登入才能觀看這支影片（伺服器被擋）。請稍後再試，或改用截圖分析。"
    );
  }
  if (/private|not available|unavailable|removed|does not exist|404/i.test(msg)) {
    return new AppError(
      422,
      "VIDEO_UNAVAILABLE",
      "這支影片不是公開影片，或已被刪除，伺服器無法取得。"
    );
  }
  if (/no video|There is no video/i.test(msg)) {
    return new AppError(422, "NO_VIDEO", "這則貼文沒有影片（可能是圖片貼文），請改用截圖分析。");
  }
  if (/File is larger than max-filesize/i.test(msg)) {
    return new AppError(413, "VIDEO_TOO_LARGE", "影片太大，暫不支援超過 80MB 的影片。");
  }
  return new AppError(502, "FETCH_FAILED", "影片取得失敗，請確認連結是公開影片後再試。");
}

/* ------------------------------------------------------------------------ */
/* Gemini：上傳影片、看片分析                                                     */
/* ------------------------------------------------------------------------ */

async function geminiFetch(url, options, apiKey) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), "x-goog-api-key": apiKey },
  });
  return response;
}

async function readGeminiError(response) {
  try {
    const data = await response.json();
    return data?.error?.message || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

function mapGeminiError(status, message) {
  if (status === 400 && /api[\s_-]?key/i.test(message)) {
    return new AppError(401, "INVALID_API_KEY", "Gemini API Key 無效，請到「API Key 設定」重新確認。");
  }
  if (status === 401 || status === 403) {
    return new AppError(401, "INVALID_API_KEY", "Gemini API Key 無效或沒有權限，請重新確認。");
  }
  if (status === 429) {
    return new AppError(429, "QUOTA_EXCEEDED", "您的 Gemini 免費額度暫時用完了，請稍後（或明天）再試。");
  }
  if (status === 503 || status === 500) {
    return new AppError(503, "GEMINI_BUSY", "Gemini 伺服器目前忙碌，請等 10～30 秒再試一次。");
  }
  return new AppError(502, "GEMINI_ERROR", `Gemini 分析失敗：${message}`);
}

/** 超過 18MB 改用 Files API（可續傳上傳） */
async function uploadToGeminiFiles(filePath, size, mimeType, apiKey) {
  const startRes = await geminiFetch(
    `${GEMINI_BASE}/upload/v1beta/files`,
    {
      method: "POST",
      headers: {
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(size),
        "X-Goog-Upload-Header-Content-Type": mimeType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: "recipe-video" } }),
    },
    apiKey
  );
  if (!startRes.ok) throw mapGeminiError(startRes.status, await readGeminiError(startRes));
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new AppError(502, "GEMINI_ERROR", "Gemini 上傳初始化失敗。");

  const bytes = await fsp.readFile(filePath);
  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(size),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: bytes,
  });
  if (!uploadRes.ok) throw mapGeminiError(uploadRes.status, await readGeminiError(uploadRes));
  const { file } = await uploadRes.json();

  // 等待 Gemini 處理影片（state: PROCESSING -> ACTIVE）
  let current = file;
  for (let i = 0; i < 60 && current?.state === "PROCESSING"; i++) {
    await sleep(2000);
    const pollRes = await geminiFetch(`${GEMINI_BASE}/v1beta/${file.name}`, { method: "GET" }, apiKey);
    if (!pollRes.ok) throw mapGeminiError(pollRes.status, await readGeminiError(pollRes));
    current = await pollRes.json();
  }
  if (current?.state !== "ACTIVE") {
    throw new AppError(502, "GEMINI_ERROR", "Gemini 處理影片失敗，請稍後再試。");
  }
  return { name: current.name, uri: current.uri, mimeType: current.mimeType || mimeType };
}

async function deleteGeminiFile(name, apiKey) {
  try {
    await geminiFetch(`${GEMINI_BASE}/v1beta/${name}`, { method: "DELETE" }, apiKey);
  } catch {
    // 刪除失敗不影響結果（Gemini 也會在 48 小時後自動刪除）
  }
}

async function generateRecipe(videoParts, promptText, apiKey) {
  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts: [...videoParts, { text: promptText }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
    },
  };

  let lastError = null;
  for (const model of GEMINI_MODELS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await geminiFetch(
        `${GEMINI_BASE}/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        apiKey
      );

      if (res.ok) {
        const data = await res.json();
        const text = (data?.candidates?.[0]?.content?.parts || [])
          .map((p) => p.text || "")
          .join("")
          .trim();
        if (!text) throw new AppError(502, "GEMINI_EMPTY", "AI 沒有回傳內容，請再試一次。");
        try {
          const parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, ""));
          return Array.isArray(parsed) ? parsed[0] : parsed;
        } catch {
          throw new AppError(502, "GEMINI_BAD_JSON", "AI 回傳格式無法解析，請再試一次。");
        }
      }

      const message = await readGeminiError(res);
      const modelUnavailable =
        res.status === 404 || /no longer available|not found|not supported/i.test(message);
      if (modelUnavailable) {
        lastError = mapGeminiError(res.status, message);
        break; // 換下一個模型
      }
      if ((res.status === 503 || res.status === 500) && attempt < 2) {
        await sleep((attempt + 1) * 2500);
        continue;
      }
      throw mapGeminiError(res.status, message);
    }
  }
  throw lastError || new AppError(502, "GEMINI_ERROR", "Gemini 分析失敗。");
}

/* ------------------------------------------------------------------------ */
/* 主流程                                                                     */
/* ------------------------------------------------------------------------ */

async function analyzeSocialVideo(normalizedUrl, platform, apiKey) {
  await acquireJobSlot();
  let job = null;
  const uploadedFiles = [];
  try {
    job = await fetchPublicVideo(normalizedUrl);

    const videoParts = [];
    let remainingInline = INLINE_MAX_BYTES;
    for (const video of job.videoFiles) {
      if (video.size <= remainingInline) {
        const data = (await fsp.readFile(video.filePath)).toString("base64");
        videoParts.push({ inline_data: { mime_type: video.mimeType, data } });
        remainingInline -= video.size;
      } else {
        const uploaded = await uploadToGeminiFiles(video.filePath, video.size, video.mimeType, apiKey);
        uploadedFiles.push(uploaded);
        videoParts.push({ file_data: { mime_type: uploaded.mimeType, file_uri: uploaded.uri } });
      }
    }

    const captionHint = job.caption
      ? `\n\n（參考：作者在貼文中寫的說明如下，若與影片內容衝突，以影片為準）\n${job.caption}`
      : "";
    const promptText = `請仔細觀看這支${platform === "IG" ? " Instagram" : " Facebook"}料理影片的畫面、字幕，並聆聽語音解說，忠實整理出影片裡真正出現的料理名稱、主要食材、配料辛香料、醬汁調味料比例，以及依序條列的實際料理步驟。原始網址：${normalizedUrl}${captionHint}`;

    const recipe = await generateRecipe(videoParts, promptText, apiKey);
    recipe.platform = platform;
    recipe.url = normalizedUrl;
    return recipe;
  } finally {
    if (job?.jobDir) fsp.rm(job.jobDir, { recursive: true, force: true }).catch(() => {});
    for (const uploaded of uploadedFiles) {
      if (uploaded?.name) deleteGeminiFile(uploaded.name, apiKey);
    }
    releaseJobSlot();
  }
}

async function handleAnalyzeVideo(req, res) {
  const apiKey = String(req.headers["x-gemini-key"] || "").trim();
  if (!apiKey || apiKey.length < 20 || apiKey === "你的_GEMINI_API_KEY") {
    throw new AppError(401, "MISSING_API_KEY", "請先設定您自己的 Gemini API Key。");
  }

  const body = await readJsonBody(req);
  const { url: normalizedUrl, platform } = normalizeSocialUrl(body.url);

  const cached = cacheGet(normalizedUrl);
  if (cached) {
    sendJson(res, 200, { recipe: cached, cached: true });
    return;
  }

  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "")
    .split(",")[0]
    .trim();
  checkRateLimit(ip);

  let job = inFlight.get(normalizedUrl);
  if (!job) {
    job = analyzeSocialVideo(normalizedUrl, platform, apiKey).finally(() =>
      inFlight.delete(normalizedUrl)
    );
    inFlight.set(normalizedUrl, job);
  }
  const recipe = await job;
  cacheSet(normalizedUrl, recipe);
  sendJson(res, 200, { recipe, cached: false });
}

/* ------------------------------------------------------------------------ */
/* 跨裝置食譜雲端同步（依同步碼分開儲存）                                       */
/* ------------------------------------------------------------------------ */

function getSyncFilePath(rawCode) {
  const code = String(rawCode || "").trim();
  if (code.length < 3 || code.length > 50) {
    throw new AppError(400, "INVALID_SYNC_CODE", "同步碼長度需為 3 到 50 個字元。");
  }
  const hash = crypto.createHash("sha256").update(code, "utf8").digest("hex");
  return path.join(SYNC_DIR, `${hash}.json`);
}

async function handleSyncGet(reqUrl, res) {
  const filePath = getSyncFilePath(reqUrl.searchParams.get("code"));
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const data = JSON.parse(raw);
    sendJson(res, 200, {
      recipes: Array.isArray(data?.recipes) ? data.recipes : [],
      updatedAt: data?.updatedAt || null,
    });
  } catch (err) {
    if (err?.code === "ENOENT") {
      sendJson(res, 200, { recipes: [], updatedAt: null });
      return;
    }
    throw err;
  }
}

async function handleSyncPost(req, res) {
  const body = await readJsonBody(req, 2 * 1024 * 1024);
  const filePath = getSyncFilePath(body.code);
  if (!Array.isArray(body.recipes)) {
    throw new AppError(400, "INVALID_RECIPES", "食譜資料格式不正確。");
  }

  const updatedAt = new Date().toISOString();
  await fsp.mkdir(SYNC_DIR, { recursive: true });
  await fsp.writeFile(
    filePath,
    JSON.stringify({ updatedAt, recipes: body.recipes }, null, 2),
    "utf8"
  );
  sendJson(res, 200, { ok: true, count: body.recipes.length, updatedAt });
}

/* ------------------------------------------------------------------------ */
/* 外部 AI 助理匯入食譜 API（POST /api/import-recipes & GET /api/imported-recipes） */
/* ------------------------------------------------------------------------ */

const importRateBuckets = new Map(); // ip -> [timestamps]

function getClientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "")
    .split(",")[0]
    .trim();
}

function checkImportRateLimit(ip) {
  const now = Date.now();
  const recent = (importRateBuckets.get(ip) || []).filter((t) => now - t < 60 * 1000);
  if (recent.length >= IMPORT_RATE_LIMIT_PER_MIN) {
    throw new AppError(429, "RATE_LIMITED", "請求過於頻繁，每分鐘最多 10 次請求。");
  }
  recent.push(now);
  importRateBuckets.set(ip, recent);
}

function verifyImportToken(req) {
  const expected = String(process.env.IMPORT_TOKEN || "").trim();
  if (!expected) {
    throw new AppError(401, "UNAUTHORIZED", "Unauthorized");
  }
  const authHeader = String(req.headers.authorization || "");
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    throw new AppError(401, "UNAUTHORIZED", "Unauthorized");
  }
  const providedBuf = Buffer.from(match[1], "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new AppError(401, "UNAUTHORIZED", "Unauthorized");
  }
}

function detectPlatformFromUrlSimple(url) {
  const lower = url.toLowerCase();
  if (/(youtube\.com|youtu\.be)/i.test(lower)) return "YT";
  if (/(facebook\.com|fb\.watch|fb\.com)/i.test(lower)) return "FB";
  if (/(instagram\.com|instagr\.am)/i.test(lower)) return "IG";
  return "其他";
}

function validateAndNormalizeImportRecipe(item, index) {
  const pos = `第 ${index + 1} 筆食譜`;
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}格式必須為 JSON 物件。`);
  }

  if (typeof item.name !== "string" || !item.name.trim()) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 name 為必填字串。`);
  }
  const name = item.name.trim();
  if (name.length > 120) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 name 長度不可超過 120 字元。`);
  }

  if (typeof item.url !== "string" || !item.url.trim()) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 url 為必填 https 連結。`);
  }
  const rawUrl = item.url.trim();
  if (rawUrl.length > 1000) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 url 長度不可超過 1000 字元。`);
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 url 格式無效。`);
  }
  if (parsedUrl.protocol !== "https:") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 url 必須為 https 連結。`);
  }

  if (!Array.isArray(item.steps)) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 steps 必須為字串陣列。`);
  }
  if (item.steps.length > 50) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 steps 數量不可超過 50 步。`);
  }
  const steps = item.steps.map((step, sIdx) => {
    if (typeof step !== "string") {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        `${pos}的 steps[${sIdx}] 必須為字串。`
      );
    }
    const trimmed = step.trim();
    if (!trimmed) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        `${pos}的 steps[${sIdx}] 不可為空字串。`
      );
    }
    if (trimmed.length > 500) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        `${pos}的 steps[${sIdx}] 長度不可超過 500 字元。`
      );
    }
    return trimmed;
  });

  if (item.mainIngredient !== undefined && typeof item.mainIngredient !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 mainIngredient 必須為字串。`);
  }
  const mainIngredient = String(item.mainIngredient ?? "未標註").trim() || "未標註";
  if (mainIngredient.length > 500) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 mainIngredient 長度不可超過 500 字元。`);
  }

  if (item.sideIngredient !== undefined && typeof item.sideIngredient !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 sideIngredient 必須為字串。`);
  }
  const sideIngredient = String(item.sideIngredient ?? "無").trim() || "無";
  if (sideIngredient.length > 500) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 sideIngredient 長度不可超過 500 字元。`);
  }

  if (item.sauce !== undefined && typeof item.sauce !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 sauce 必須為字串。`);
  }
  const sauce = String(item.sauce ?? "依個人口味調整【AI建議】").trim() || "依個人口味調整【AI建議】";
  if (sauce.length > 1000) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 sauce 長度不可超過 1000 字元。`);
  }

  if (item.platform !== undefined && typeof item.platform !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 platform 必須為字串。`);
  }
  const rawPlatform = String(item.platform || "").trim();
  if (rawPlatform.length > 20) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 platform 長度不可超過 20 字元。`);
  }
  const upperPlatform = rawPlatform.toUpperCase();
  const platform =
    upperPlatform === "YT" || upperPlatform === "YOUTUBE"
      ? "YT"
      : upperPlatform === "FB" || upperPlatform === "FACEBOOK"
        ? "FB"
        : upperPlatform === "IG" || upperPlatform === "INSTAGRAM"
          ? "IG"
          : detectPlatformFromUrlSimple(parsedUrl.href);

  if (item.id !== undefined && typeof item.id !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 id 必須為字串。`);
  }
  const id = String(item.id || "").trim();
  if (id.length > 120) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 id 長度不可超過 120 字元。`);
  }

  if (item.createdAt !== undefined && typeof item.createdAt !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 createdAt 必須為字串。`);
  }
  const createdAtRaw = String(item.createdAt || "").trim();
  if (createdAtRaw.length > 50) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 createdAt 長度不可超過 50 字元。`);
  }
  if (createdAtRaw && Number.isNaN(Date.parse(createdAtRaw))) {
    throw new AppError(400, "VALIDATION_ERROR", `${pos}的 createdAt 必須為有效的日期時間字串。`);
  }

  return {
    id,
    name,
    mainIngredient,
    sideIngredient,
    sauce,
    steps,
    platform,
    url: parsedUrl.href,
    createdAt: createdAtRaw || new Date().toISOString(),
  };
}

async function readImportedRecipes() {
  try {
    const raw = await fsp.readFile(IMPORTED_RECIPES_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.recipes) ? parsed.recipes : [];
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
}

async function writeImportedRecipes(recipes) {
  await fsp.mkdir(SYNC_DIR, { recursive: true });
  const tmpFile = `${IMPORTED_RECIPES_FILE}.tmp`;
  await fsp.writeFile(
    tmpFile,
    JSON.stringify({ updatedAt: new Date().toISOString(), recipes }, null, 2),
    "utf8"
  );
  await fsp.rename(tmpFile, IMPORTED_RECIPES_FILE);
}

async function handleImportRecipes(req, res) {
  checkImportRateLimit(getClientIp(req));
  verifyImportToken(req);

  const body = await readJsonBody(req, IMPORT_MAX_BODY_BYTES);
  if (!body || !Array.isArray(body.recipes)) {
    throw new AppError(400, "VALIDATION_ERROR", "請求內容必須包含 recipes 陣列。");
  }
  if (body.recipes.length === 0) {
    throw new AppError(400, "VALIDATION_ERROR", "recipes 陣列不可為空。");
  }
  if (body.recipes.length > IMPORT_MAX_RECIPES_PER_BATCH) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `單次最多匯入 ${IMPORT_MAX_RECIPES_PER_BATCH} 道食譜。`
    );
  }

  const validated = body.recipes.map((item, idx) => validateAndNormalizeImportRecipe(item, idx));
  const existing = await readImportedRecipes();
  const existingUrls = new Set(existing.map((r) => String(r?.url || "").trim()).filter(Boolean));
  const existingIds = new Set(existing.map((r) => String(r?.id || "").trim()).filter(Boolean));

  let added = 0;
  let skipped = 0;
  const newlyAdded = [];

  for (const recipe of validated) {
    if (existingUrls.has(recipe.url)) {
      skipped++;
      continue;
    }
    existingUrls.add(recipe.url);

    let finalId = recipe.id;
    if (!finalId || existingIds.has(finalId)) {
      finalId = crypto.randomUUID();
    }
    existingIds.add(finalId);

    newlyAdded.push({ ...recipe, id: finalId });
    added++;
  }

  const updated = [...newlyAdded, ...existing];
  if (added > 0) {
    await writeImportedRecipes(updated);
  }

  sendJson(res, 200, { added, skipped, total: updated.length });
}

async function handleGetImportedRecipes(res) {
  const recipes = await readImportedRecipes();
  sendJson(res, 200, { recipes });
}

async function serveStatic(req, res) {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const relative = STATIC_FILES.get(urlPath);
  if (!relative) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  try {
    const content = await fsp.readFile(path.join(PUBLIC_DIR, relative));
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(relative)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(content);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = reqUrl.pathname;

    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, videoAnalysis: true, cloudSync: true });
      return;
    }
    if (pathname === "/api/analyze-video") {
      if (req.method !== "POST") throw new AppError(405, "METHOD_NOT_ALLOWED", "Method Not Allowed");
      await handleAnalyzeVideo(req, res);
      return;
    }
    if (pathname === "/api/import-recipes") {
      if (req.method !== "POST") throw new AppError(405, "METHOD_NOT_ALLOWED", "Method Not Allowed");
      await handleImportRecipes(req, res);
      return;
    }
    if (pathname === "/api/imported-recipes") {
      if (req.method !== "GET") throw new AppError(405, "METHOD_NOT_ALLOWED", "Method Not Allowed");
      await handleGetImportedRecipes(res);
      return;
    }
    if (pathname === "/api/sync") {
      if (req.method === "GET") {
        await handleSyncGet(reqUrl, res);
        return;
      }
      if (req.method === "POST") {
        await handleSyncPost(req, res);
        return;
      }
      throw new AppError(405, "METHOD_NOT_ALLOWED", "Method Not Allowed");
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      throw new AppError(405, "METHOD_NOT_ALLOWED", "Method Not Allowed");
    }
    await serveStatic(req, res);
  } catch (err) {
    const status = err instanceof AppError ? err.status : 500;
    const code = err instanceof AppError ? err.code : "SERVER_ERROR";
    const message = err instanceof AppError ? err.message : "伺服器發生錯誤，請稍後再試。";
    if (!(err instanceof AppError)) console.error("[server]", err?.message || err);
    if (!res.headersSent) sendJson(res, status, { error: { code, message } });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`AI 食譜櫃伺服器已啟動：http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/`);
});
