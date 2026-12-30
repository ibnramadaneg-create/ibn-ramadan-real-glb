/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import express from "express";
import http from "http";
import path from "path";
import fs from "fs";

import { GoogleGenAI } from "@google/genai";
import { WebSocketServer, WebSocket } from "ws";
import {
  getApp as getAdminApp,
  getApps as getAdminApps,
  initializeApp as initAdminApp,
} from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import {
  VOICEPRINT_SAMPLE_RATE,
  deleteOwnerVoiceprint,
  enrollOwnerSamples,
  getOwnerVoiceprintStatus,
  isOwnerVoiceprintEnrolled,
  prewarmVoiceModelIfEnrolled,
  updateVoiceprintThreshold,
  verifyOwnerUtterance,
} from "./lib/server-voice-biometrics";
import {
  approveDevicePairing,
  attachAgentWebSocketHandlers,
  dispatchCommandToDevice,
  getOwnerDevices,
  initDevicePairing,
  listAuditLogsForOwner,
  pollDevicePairing,
  revokeOwnerDevice,
  updateOwnerDeviceSettings,
} from "./lib/server-device-hub";

let adminProjectId = "";
try {
  const cfgPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(cfgPath)) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    if (
      typeof cfg?.projectId === "string" &&
      cfg.projectId &&
      cfg.projectId !== "remixed-project-id"
    ) {
      adminProjectId = cfg.projectId;
    }
  }
} catch (err) {
  console.warn("[Backend] Unable to read firebase-applet-config.json:", err);
}

function getFirebaseAdminAuth() {
  if (!adminProjectId) return null;
  const app = getAdminApps().length
    ? getAdminApp()
    : initAdminApp({ projectId: adminProjectId });
  return getAdminAuth(app);
}

function getConfiguredOwnerEmail(): string {
  return (process.env.OWNER_EMAIL || "ibnramadan.eg@gmail.com").trim().toLowerCase();
}

async function verifyCallerIdToken(
  rawToken: unknown
): Promise<{ uid: string; emailVerified: boolean; email: string } | null> {
  if (typeof rawToken !== "string" || !rawToken.trim()) return null;
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(rawToken.trim());
    if (!decoded?.uid) return null;
    return {
      uid: decoded.uid,
      emailVerified: decoded.email_verified === true,
      email: typeof decoded.email === "string" ? decoded.email.trim().toLowerCase() : "",
    };
  } catch {
    return null;
  }
}

function isAllowedWsOrigin(req: any): boolean {
  const origin = req?.headers?.origin;
  if (!origin || typeof origin !== "string") return false;
  try {
    const parsed = new URL(origin);
    const h = parsed.hostname.toLowerCase();
    const appUrl = (process.env.APP_URL || "").trim();
    if (appUrl) {
      try {
        if (parsed.origin === new URL(appUrl).origin) return true;
      } catch {}
    }
    const xfh = String(req?.headers?.["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
    if (xfh && parsed.host.toLowerCase() === xfh) return true;
    const isCloudRun = Boolean(process.env.K_SERVICE || appUrl);
    if (!isCloudRun && (h === "localhost" || h === "127.0.0.1")) return true;
    if (!isCloudRun) {
      const hostHeader = String(req?.headers?.host || "").split(",")[0].trim().toLowerCase();
      if (hostHeader && parsed.host.toLowerCase() === hostHeader) return true;
    }
    return h === "ai.studio" || h.endsWith(".ai.studio") || h === "aistudio.google.com";
  } catch {
    return false;
  }
}

function isAllowedHttpOrigin(req: any): boolean {
  const origin = req?.headers?.origin;
  if (typeof origin === "string" && origin.trim()) {
    return isAllowedWsOrigin(req);
  }
  const referer = req?.headers?.referer;
  if (typeof referer === "string" && referer.trim()) {
    try {
      const fakeReq = { headers: { ...req.headers, origin: new URL(referer).origin } };
      return isAllowedWsOrigin(fakeReq);
    } catch {
      return false;
    }
  }
  const secFetchSite = String(req?.headers?.["sec-fetch-site"] || "").toLowerCase();
  if (secFetchSite === "same-origin") return true;
  // Block cross-site or anonymous script requests lacking a valid same-origin header in production
  const isCloudRun = Boolean(process.env.K_SERVICE || (process.env.APP_URL || "").trim());
  return !isCloudRun;
}

async function requireVerifiedRestAuth(req: any, res: any, next: any) {
  if (!isAllowedHttpOrigin(req)) {
    return res.status(403).json({ error: "Origin not allowed." });
  }
  const authHeader = String(req?.headers?.authorization || "");
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const caller = await verifyCallerIdToken(token);
  if (!caller || !caller.emailVerified) {
    return res.status(401).json({
      error: "AUTH_REQUIRED: يرجى تسجيل الدخول بحساب Google للوصول إلى هذه الخدمة.",
    });
  }
  req.verifiedUser = caller;
  next();
}

async function requireOwnerAdminAuth(req: any, res: any, next: any) {
  if (!isAllowedHttpOrigin(req)) {
    return res.status(403).json({ error: "Origin not allowed." });
  }
  const authHeader = String(req?.headers?.authorization || "");
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const caller = await verifyCallerIdToken(token);
  if (!caller || !caller.emailVerified) {
    return res.status(401).json({
      error: "AUTH_REQUIRED: يرجى تسجيل الدخول بحساب Google الموثق لصاحب المؤسسة.",
    });
  }
  const ownerEmail = getConfiguredOwnerEmail();
  if (!caller.email || caller.email !== ownerEmail) {
    return res.status(403).json({
      error: "OWNER_ONLY: هذه الإعدادات مخصصة لصاحب المؤسسة فقط.",
    });
  }
  req.verifiedUser = caller;
  next();
}


class BoundedMap<K, V> extends Map<K, V> {
  maxEntries: number;
  constructor(maxEntries: number) {
    super();
    this.maxEntries = maxEntries;
  }
  set(key: K, value: V): this {
    if (this.has(key)) {
      this.delete(key);
    } else if (this.size >= this.maxEntries) {
      const oldest = this.keys().next().value;
      if (oldest !== undefined) this.delete(oldest);
    }
    return super.set(key, value);
  }
}

const rateBuckets = new BoundedMap<string, number[]>(1000);
function isRateLimited(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = rateBuckets.get(key) || [];
  const fresh = prev.filter((ts) => now - ts < windowMs);
  if (fresh.length >= maxRequests) {
    rateBuckets.set(key, fresh);
    return true;
  }
  fresh.push(now);
  rateBuckets.set(key, fresh);
  return false;
}

const activeLiveSocketsByIp = new Map<string, number>();
const MAX_CONCURRENT_LIVE_PER_IP = 3;
const MAX_LIVE_CONNECTS_PER_MIN = 6;
const LIVE_MAX_SESSION_MS = 15 * 60 * 1000;
const LIVE_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

function getWsIpKey(req: any): string {
  const xffParts = String(req?.headers?.["x-forwarded-for"] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const xff = xffParts.length >= 2 ? xffParts[xffParts.length - 2] : (xffParts[0] || "");
  return `ip:${xff || req?.socket?.remoteAddress || "unknown"}`;
}


function stripHttpOptions(val: any): any {
  if (!val || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(stripHttpOptions);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    if (
      k === "httpOptions" ||
      k === "http_options" ||
      k === "__proto__" ||
      k === "constructor" ||
      k === "prototype" ||
      k === "cachedContent" ||
      k === "cached_content" ||
      k === "fileSearch" ||
      k === "file_search" ||
      k === "corpora" ||
      k === "semanticRetriever" ||
      k === "semantic_retriever"
    ) continue;
    if ((k === "fileData" || k === "file_data") && v && typeof v === "object") {
      const rawU = (v as any).fileUri ?? (v as any).file_uri;
      const u = typeof rawU === "string" ? rawU.trim() : "";
      if (!/^https:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(u)) continue;
    }
    out[k] = stripHttpOptions(v);
  }
  return out;
}

const LIVE_MODEL_RE = /^(?!.*\.\.)(?:models\/)?(?:gemini-|lyria-)[a-zA-Z0-9._-]{1,64}$/;
function safeLiveModel(model: unknown, fallback: string): string {
  if (typeof model !== "string" || !model) return fallback;
  if (!LIVE_MODEL_RE.test(model)) throw new Error("Invalid model name.");
  return model;
}


const MODEL_UPGRADES: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3-flash-preview",
  "gemini-2.5-pro": "gemini-3.1-pro-preview",
  "gemini-3-pro-preview": "gemini-3.1-pro-preview",
  "gemini-2.0-flash": "gemini-3-flash-preview",
  "gemini-2.0-flash-exp": "gemini-3-flash-preview",
  "gemini-3.5-flash": "gemini-2.5-flash-lite",
  "gemini-2.5-flash-preview-native-audio-dialog": "gemini-2.5-flash-native-audio-preview-12-2025",
  "gemini-2.5-flash-exp-native-audio-thinking-dialog": "gemini-2.5-flash-native-audio-preview-12-2025",
};

const ALLOWED_MODEL_RE = /^(?!.*\.\.)(?:models\/)?(?:gemini-|imagen-|veo-|lyria-|learnlm-|text-embedding-|gemini-embedding-)[a-zA-Z0-9._-]+$/;

function resolveModel(model?: string): string {
  const candidate = !model ? "gemini-3-flash-preview" : MODEL_UPGRADES[model] || model;
  if (!ALLOWED_MODEL_RE.test(candidate)) {
    throw new Error(`Disallowed model: ${candidate}`);
  }
  return candidate;
}

function serializeGenerateContentResponse(r: any) {
  return {
    candidates: r?.candidates,
    promptFeedback: r?.promptFeedback,
    usageMetadata: r?.usageMetadata,
    modelVersion: r?.modelVersion,
    responseId: r?.responseId,
    text: r?.text,
    functionCalls: r?.functionCalls,
    data: r?.data,
    executableCode: r?.executableCode,
    codeExecutionResult: r?.codeExecutionResult,
  };
}

const chats = new BoundedMap<string, any>(200);
const videoOps = new BoundedMap<string, { op: any; ownerKey: string }>(100);

function getClientKey(req: any): string {
  const raw = req?.headers?.["x-client-id"];
  if (typeof raw === "string" && /^[a-zA-Z0-9_-]{8,128}$/.test(raw.trim())) {
    return `cid:${raw.trim()}`;
  }
  const xffParts = String(req?.headers?.["x-forwarded-for"] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const xff = xffParts.length >= 2 ? xffParts[xffParts.length - 2] : (xffParts[0] || "");
  return `ip:${xff || req?.ip || req?.socket?.remoteAddress || "unknown"}`;
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 2);
  const server = http.createServer(app);
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.use((req, _res, next) => {
    if (req.body && typeof req.body === "object") {
      req.body = stripHttpOptions(req.body);
    }
    next();
  });

  for (const dir of ["examples", "assets", "public"]) {
    const dirPath = path.join(process.cwd(), dir);
    if (fs.existsSync(dirPath)) {
      app.use(`/${dir}`, express.static(dirPath));
    }
  }

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  app.get("/api/health", async (_req, res) => {
    let ownerVoiceprintEnrolled = false;
    try {
      ownerVoiceprintEnrolled = await isOwnerVoiceprintEnrolled();
    } catch {}
    res.json({
      status: "ok",
      hasKey: Boolean(process.env.GEMINI_API_KEY || process.env.API_KEY),
      ownerVoiceprintEnrolled,
    });
  });

  // -------------------------------------------------------------------------
  // Owner-only Personal Voice Recognition administration routes
  // Strictly requires verified Firebase Google ID token matching OWNER_EMAIL.
  // Never returns embeddings, ciphertext, IVs, auth tags, or raw audio.
  // -------------------------------------------------------------------------
  app.get("/api/voiceprint/status", requireOwnerAdminAuth, async (req, res): Promise<any> => {
    if (isRateLimited(`vp_status:${getWsIpKey(req)}`, 30, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED: انتظر قليلاً ثم أعد المحاولة." });
    }
    try {
      const status = await getOwnerVoiceprintStatus();
      return res.json(status);
    } catch (error: any) {
      console.error("[Voiceprint] status error:", error?.message || error);
      return res.status(500).json({ error: "تعذر قراءة حالة البصمة الصوتية حالياً." });
    }
  });

  app.post("/api/voiceprint/enroll", requireOwnerAdminAuth, async (req, res): Promise<any> => {
    if (isRateLimited(`vp_enroll:${getWsIpKey(req)}`, 6, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED: تم تجاوز عدد محاولات التسجيل مؤقتاً." });
    }
    try {
      const { consent, samples, threshold } = req.body || {};
      if (consent !== true) {
        return res.status(400).json({
          error: "CONSENT_REQUIRED: يجب الموافقة الصريحة على معالجة البصمة الصوتية قبل التسجيل.",
        });
      }
      if (!Array.isArray(samples)) {
        return res.status(400).json({
          error: "INVALID_SAMPLES: يجب إرسال العينات الصوتية المطلوبة.",
        });
      }
      const result = await enrollOwnerSamples(samples, { threshold });
      if (!result.ok) {
        return res.status(400).json({
          error: result.arabicError || "تعذر تسجيل البصمة الصوتية. تأكد من وضوح الصوت.",
          code: result.error,
          sampleQualities: result.sampleQualities,
        });
      }
      return res.json({
        ok: true,
        sampleCount: result.sampleCount,
        threshold: result.threshold,
        enrolledAt: result.enrolledAt,
        storageMode: result.storageMode,
        ephemeralKey: result.ephemeralKey,
        consistencyScore: result.consistencyScore,
      });
    } catch (error: any) {
      console.error("[Voiceprint] enroll error:", error?.message || error);
      return res.status(500).json({
        error: "تعذر استخراج أو حفظ البصمة الصوتية حالياً. يرجى المحاولة بعد قليل.",
      });
    }
  });

  app.patch("/api/voiceprint/settings", requireOwnerAdminAuth, async (req, res): Promise<any> => {
    if (isRateLimited(`vp_patch:${getWsIpKey(req)}`, 20, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED: انتظر قليلاً ثم أعد المحاولة." });
    }
    try {
      const updated = await updateVoiceprintThreshold(req.body?.threshold);
      if (!updated.ok) {
        return res.status(404).json({ error: updated.error || "لا توجد بصمة مسجلة." });
      }
      return res.json(updated);
    } catch (error: any) {
      console.error("[Voiceprint] settings error:", error?.message || error);
      return res.status(500).json({ error: "تعذر تحديث إعدادات البصمة الصوتية." });
    }
  });

  app.delete("/api/voiceprint", requireOwnerAdminAuth, async (req, res): Promise<any> => {
    if (isRateLimited(`vp_delete:${getWsIpKey(req)}`, 10, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED: انتظر قليلاً ثم أعد المحاولة." });
    }
    try {
      const deleted = await deleteOwnerVoiceprint();
      return res.json(deleted);
    } catch (error: any) {
      console.error("[Voiceprint] delete error:", error?.message || error);
      return res.status(500).json({ error: "تعذر حذف البصمة الصوتية حالياً." });
    }
  });

  // -------------------------------------------------------------------------
  // Multi-user Windows Desktop Agent Pairing & Remote Control REST API
  // Note: /pair/init and /pair/poll are called by the native Windows Desktop Agent
  // (no browser Origin header); protected by strict per-IP rate limits, Ed25519
  // public key validation, 5-min SHA-256 hashed pairing code, and constant-time claimSecret.
  // All user management & command dispatch routes strictly require verified Firebase ID token
  // + same-origin + strict ownerUid isolation.
  // -------------------------------------------------------------------------
  app.post("/api/devices/pair/init", async (req, res): Promise<any> => {
    if (isRateLimited(`dev_pair_init:${getWsIpKey(req)}`, 10, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED: حاول مرة أخرى بعد دقيقة." });
    }
    try {
      const result = await initDevicePairing({
        deviceName: req.body?.deviceName,
        osVersion: req.body?.osVersion,
        agentVersion: req.body?.agentVersion,
        publicKeyPem: req.body?.publicKeyPem,
      });
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      return res.json(result);
    } catch (error: any) {
      console.error("[DeviceHub] pair/init error:", error?.message || error);
      return res.status(500).json({ error: "تعذر بدء ربط الجهاز حالياً." });
    }
  });

  app.post("/api/devices/pair/poll", async (req, res): Promise<any> => {
    if (isRateLimited(`dev_pair_poll:${getWsIpKey(req)}`, 40, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED" });
    }
    try {
      const result = await pollDevicePairing({
        pairingId: req.body?.pairingId,
        claimSecret: req.body?.claimSecret,
      });
      return res.json(result);
    } catch {
      return res.status(500).json({ status: "expired" });
    }
  });

  app.post("/api/devices/pair/approve", requireVerifiedRestAuth, async (req: any, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    if (isRateLimited(`dev_pair_approve:${req.verifiedUser.uid}`, 10, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED: تم تجاوز حد المحاولات مؤقتاً." });
    }
    try {
      const result = await approveDevicePairing({
        ownerUid: req.verifiedUser.uid,
        pairingCode: req.body?.pairingCode,
        customDeviceName: req.body?.deviceName,
        permissions: req.body?.permissions,
        allowedFolders: req.body?.allowedFolders,
      });
      if (!result.ok) {
        return res.status(result.statusCode || 400).json({ error: result.error });
      }
      return res.json(result);
    } catch (error: any) {
      console.error("[DeviceHub] pair/approve error:", error?.message || error);
      return res.status(500).json({ error: "تعذر إتمام ربط الجهاز حالياً." });
    }
  });

  app.get("/api/devices", requireVerifiedRestAuth, async (req: any, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    try {
      const result = await getOwnerDevices(req.verifiedUser.uid);
      return res.json(result);
    } catch (error: any) {
      console.error("[DeviceHub] list error:", error?.message || error);
      return res.status(500).json({ error: "تعذر جلب الأجهزة المرتبطة حالياً." });
    }
  });

  app.patch("/api/devices/:deviceId", requireVerifiedRestAuth, async (req: any, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    if (isRateLimited(`dev_patch:${req.verifiedUser.uid}`, 30, 60_000)) {
      return res.status(429).json({ error: "RATE_LIMITED" });
    }
    try {
      const result = await updateOwnerDeviceSettings({
        ownerUid: req.verifiedUser.uid,
        deviceId: String(req.params.deviceId || ""),
        permissions: req.body?.permissions,
        allowedFolders: req.body?.allowedFolders,
        controlPaused: req.body?.controlPaused,
        deviceName: req.body?.deviceName,
      });
      if (!result.ok) {
        return res.status(result.statusCode || 404).json({ error: result.error });
      }
      return res.json(result);
    } catch (error: any) {
      console.error("[DeviceHub] patch error:", error?.message || error);
      return res.status(500).json({ error: "تعذر تحديث إعدادات الجهاز." });
    }
  });

  app.delete("/api/devices/:deviceId", requireVerifiedRestAuth, async (req: any, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    try {
      const result = await revokeOwnerDevice(req.verifiedUser.uid, String(req.params.deviceId || ""));
      if (!result.ok) {
        return res.status(result.statusCode || 404).json({ error: result.error });
      }
      return res.json(result);
    } catch (error: any) {
      console.error("[DeviceHub] revoke error:", error?.message || error);
      return res.status(500).json({ error: "تعذر فصل الجهاز حالياً." });
    }
  });

  app.post("/api/devices/:deviceId/command", requireVerifiedRestAuth, async (req: any, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    if (isRateLimited(`dev_cmd:${req.verifiedUser.uid}`, 40, 60_000)) {
      return res.status(429).json({
        status: "denied",
        message: "تم تجاوز حد إرسال الأوامر مؤقتاً. انتظر قليلاً ثم أعد المحاولة.",
      });
    }
    try {
      const receipt = await dispatchCommandToDevice({
        ownerUid: req.verifiedUser.uid,
        deviceId: String(req.params.deviceId || ""),
        tool: req.body?.tool,
        args: req.body?.args,
      });
      return res.json(receipt);
    } catch (error: any) {
      console.error("[DeviceHub] command error:", error?.message || error);
      return res.status(500).json({
        status: "error",
        message: "حدث خطأ أثناء تمرير الأمر إلى الجهاز.",
      });
    }
  });

  app.get("/api/devices/audit", requireVerifiedRestAuth, async (req: any, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    try {
      const deviceId = typeof req.query?.deviceId === "string" ? req.query.deviceId.trim() : undefined;
      const entries = await listAuditLogsForOwner(req.verifiedUser.uid, deviceId || undefined);
      return res.json({ entries });
    } catch {
      return res.status(500).json({ error: "تعذر جلب سجل العمليات." });
    }
  });

  // Publicly accessible for the Excel Converter UI, protected by same-origin check and per-client rate limiting
  app.post("/api/generate-content", async (req, res): Promise<any> => {
    try {
      if (!isAllowedHttpOrigin(req)) {
        return res.status(403).json({ error: "Origin not allowed." });
      }
      if (isRateLimited(`gen:${getClientKey(req)}`, 20, 60_000)) {
        return res.status(429).json({
          error: "تم تجاوز حد الاستخدام المؤقت لخدمة التحليل. انتظر قليلاً ثم حاول مرة أخرى.",
        });
      }
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const ai = new GoogleGenAI({ apiKey });
      const params = { ...req.body, model: resolveModel(req.body?.model) };
      const response = await ai.models.generateContent(params);
      return res.json(serializeGenerateContentResponse(response));
    } catch (error: any) {
      console.error("[Backend] /api/generate-content error:", error?.message || error);
      return res.status(500).json({ error: error.message || "Failed to generate content." });
    }
  });

  app.post("/api/generate-content-stream", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const ai = new GoogleGenAI({ apiKey });
      const params = { ...req.body, model: resolveModel(req.body?.model) };
      const stream = await ai.models.generateContentStream(params);
      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      for await (const chunk of stream) {
        res.write(JSON.stringify(serializeGenerateContentResponse(chunk)) + "\n");
      }
      res.end();
    } catch (error: any) {
      console.error("[Backend] /api/generate-content-stream error:", error);
      if (!res.headersSent) {
        return res.status(500).json({ error: error.message || "Failed to stream content." });
      }
      res.end();
    }
  });

  app.post("/api/chat-message", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const { sessionId, model, config, history, message, msgConfig } = req.body || {};
      const ai = new GoogleGenAI({ apiKey });
      const chatKey = sessionId ? `${getClientKey(req)}:${String(sessionId).slice(0, 128)}` : "";
      let chat = chatKey ? chats.get(chatKey) : undefined;
      if (!chat) {
        chat = ai.chats.create({
          model: resolveModel(model),
          config,
          history,
        });
        if (chatKey) chats.set(chatKey, chat);
      }
      const response = await chat.sendMessage({ message, config: msgConfig });
      return res.json(serializeGenerateContentResponse(response));
    } catch (error: any) {
      console.error("[Backend] /api/chat-message error:", error);
      return res.status(500).json({ error: error.message || "Failed to send chat message." });
    }
  });

  app.post("/api/chat-stream", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const { sessionId, model, config, history, message, msgConfig } = req.body || {};
      const ai = new GoogleGenAI({ apiKey });
      const chatKey = sessionId ? `${getClientKey(req)}:${String(sessionId).slice(0, 128)}` : "";
      let chat = chatKey ? chats.get(chatKey) : undefined;
      if (!chat) {
        chat = ai.chats.create({
          model: resolveModel(model),
          config,
          history,
        });
        if (chatKey) chats.set(chatKey, chat);
      }
      const stream = await chat.sendMessageStream({ message, config: msgConfig });
      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      for await (const chunk of stream) {
        res.write(JSON.stringify(serializeGenerateContentResponse(chunk)) + "\n");
      }
      res.end();
    } catch (error: any) {
      console.error("[Backend] /api/chat-stream error:", error);
      if (!res.headersSent) {
        return res.status(500).json({ error: error.message || "Failed to stream chat message." });
      }
      res.end();
    }
  });

  app.post("/api/embed-content", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const ai = new GoogleGenAI({ apiKey });
      const response = await ai.models.embedContent({ ...req.body, model: resolveModel(req.body?.model || "gemini-embedding-2-preview") });
      return res.json(response);
    } catch (error: any) {
      console.error("[Backend] /api/embed-content error:", error);
      return res.status(500).json({ error: error.message || "Failed to embed content." });
    }
  });

  app.post("/api/generate-images", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const ai = new GoogleGenAI({ apiKey });
      const resolvedImgModel = resolveModel(req.body?.model || "imagen-3.0-generate-002");
      try {
        const response = await ai.models.generateImages({ ...req.body, model: resolvedImgModel });
        return res.json(response);
      } catch (imgErr: any) {
        console.warn("[Backend] generateImages failed, falling back to gemini-2.5-flash-image:", imgErr?.message);
        const fallbackResp = await ai.models.generateContent({
          model: "gemini-2.5-flash-image",
          contents: req.body?.prompt || "Generate image",
          config: {
            responseModalities: ["IMAGE", "TEXT"],
          },
        });
        const parts = fallbackResp?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find((p: any) => p?.inlineData?.data);
        if (imgPart?.inlineData?.data) {
          return res.json({
            generatedImages: [
              {
                image: {
                  imageBytes: imgPart.inlineData.data,
                  mimeType: imgPart.inlineData.mimeType || "image/png",
                },
              },
            ],
          });
        }
        throw imgErr;
      }
    } catch (error: any) {
      console.error("[Backend] /api/generate-images error:", error);
      return res.status(500).json({ error: error.message || "Failed to generate images." });
    }
  });

  app.post("/api/generate-videos", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const ai = new GoogleGenAI({ apiKey });
      const body = { ...req.body };
      delete body.video;
      if (body.video && typeof body.video === 'object') { const c = { ...body.video }; delete c.uri; delete c.videoUri; body.video = Object.keys(c).length ? c : undefined; }
      delete body.source;
      body.model = resolveModel(body.model || "veo-3.1-fast-generate-preview");
      const op = await ai.models.generateVideos(body);
      if (op.name) {
        videoOps.set(op.name, { op, ownerKey: getClientKey(req) });
      }
      return res.json({
        name: op.name,
        done: op.done,
        metadata: op.metadata,
        error: op.error,
        response: op.response,
      });
    } catch (error: any) {
      console.error("[Backend] /api/generate-videos error:", error);
      return res.status(500).json({ error: error.message || "Failed to start video generation." });
    }
  });

  app.post("/api/videos-operation", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          error: "API key is not configured. Please add your GEMINI_API_KEY in Settings > Secrets.",
        });
      }
      const ai = new GoogleGenAI({ apiKey });
      const opName = req.body?.operation?.name;
      const storedOp = opName ? videoOps.get(opName) : undefined;
      if (!storedOp || storedOp.ownerKey !== getClientKey(req)) {
        return res.status(404).json({ error: "Video operation not found on server." });
      }
      const op = await ai.operations.getVideosOperation({ operation: storedOp.op });
      if (op.name) {
        videoOps.set(op.name, { op, ownerKey: getClientKey(req) });
      }
      const responseCopy = op.response ? JSON.parse(JSON.stringify(op.response)) : undefined;
      if (op.done && responseCopy?.generatedVideos) {
        for (const gv of responseCopy.generatedVideos) {
          if (gv.video?.uri) {
            const b64 = Buffer.from(gv.video.uri, "utf-8").toString("base64url");
            gv.video.uri = `/api/video-download?b64=${b64}`;
          }
        }
      }
      return res.json({
        name: op.name,
        done: op.done,
        metadata: op.metadata,
        error: op.error,
        response: responseCopy,
      });
    } catch (error: any) {
      console.error("[Backend] /api/videos-operation error:", error);
      return res.status(500).json({ error: error.message || "Failed to poll video operation." });
    }
  });

  app.get("/api/video-download", (_req, res) => {
    res.status(404).json({ error: "Video download is not enabled for this applet." });
  });

  app.post("/api/maps-grounding", requireVerifiedRestAuth, async (req, res): Promise<any> => {
    try {
      const apiKey = (process.env.GEMINI_API_KEY || process.env.API_KEY || "").trim();
      if (!apiKey) {
        return res.status(503).json({ error: "GEMINI_API_KEY is not configured on the server." });
      }
      const rawBody = stripHttpOptions({ ...(req.body?.requestBody || req.body || {}) });
      delete rawBody.model;
      rawBody.tools = [{ google_maps: {} }];
      const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent";
      const apiResponse = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(rawBody),
      });
      const data = await apiResponse.json().catch(() => ({}));
      return res.status(apiResponse.status).json(data);
    } catch (error: any) {
      console.error("[Backend] /api/maps-grounding error:", error);
      return res.status(500).json({ error: error.message || "Failed to execute maps grounding." });
    }
  });

  // Server-side Voice Studio preview route for Gemini prebuilt voices (cached WAV, rate-limited)
  const ALLOWED_PREVIEW_VOICES = new Set([
    "Aoede",
    "Charon",
    "Fenrir",
    "Kore",
    "Leda",
    "Orus",
    "Puck",
    "Zephyr",
  ]);
  const VOICE_PREVIEW_SAMPLE_TEXT = "أهلاً بيك، معاك ابن رمضان، مساعدك الذكي في مؤسسة ابن رمضان.";
  const voicePreviewCache = new BoundedMap<string, Buffer>(16);

  function pcm16ToWav(pcmBuffer: Buffer, sampleRate = 24000, channels = 1, bitDepth = 16): Buffer {
    const byteRate = (sampleRate * channels * bitDepth) / 8;
    const blockAlign = (channels * bitDepth) / 8;
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + pcmBuffer.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitDepth, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcmBuffer.length, 40);
    return Buffer.concat([header, pcmBuffer]);
  }

  app.post("/api/voice-preview", async (req, res): Promise<any> => {
    if (!isAllowedHttpOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    const ipKey = getWsIpKey(req);
    const voiceName = typeof req.body?.voiceName === "string" ? req.body.voiceName.trim() : "";
    if (!ALLOWED_PREVIEW_VOICES.has(voiceName)) {
      return res.status(400).json({ error: "Invalid voice name." });
    }

    const cached = voicePreviewCache.get(voiceName);
    if (cached) {
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.status(200).send(cached);
    }

    if (isRateLimited(`voice_preview:${ipKey}`, 12, 60_000)) {
      return res.status(429).json({
        error: "RATE_LIMITED: تم تجاوز حد تجربة الأصوات مؤقتاً. انتظر قليلاً ثم حاول مرة أخرى.",
      });
    }

    const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: "GEMINI_API_KEY is not configured on the server." });
    }

    try {
      const ttsClient = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });
      const response = await ttsClient.models.generateContent({
        model: "gemini-2.5-flash-preview-tts",
        contents: [{ parts: [{ text: VOICE_PREVIEW_SAMPLE_TEXT }] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });
      const inlineData = response?.candidates?.[0]?.content?.parts?.find(
        (p: any) => p?.inlineData?.data
      )?.inlineData;
      if (!inlineData?.data) {
        return res.status(502).json({ error: "لم يُرجع الخادم بيانات صوتية لهذه العينة." });
      }
      const rawBuf = Buffer.from(inlineData.data, "base64");
      const mime = String(inlineData.mimeType || "");
      const wavBuf = mime.includes("wav") ? rawBuf : pcm16ToWav(rawBuf, 24000, 1, 16);
      voicePreviewCache.set(voiceName, wavBuf);

      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.status(200).send(wavBuf);
    } catch (error: any) {
      console.error("[Backend] /api/voice-preview error:", error?.message || error);
      return res.status(502).json({
        error: "تعذر توليد عينة الصوت من Gemini حالياً. حاول مرة أخرى بعد قليل.",
      });
    }
  });

  // WebSocket Relays using manual upgrade routing so /api/live-ws and /api/agent-ws never conflict
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  const agentWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  agentWss.on("connection", (ws: WebSocket) => {
    attachAgentWebSocketHandlers(ws);
  });

  server.on("upgrade", (req: any, socket: any, head: any) => {
    let pathname = "";
    try {
      pathname = new URL(req.url || "/", "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === "/api/live-ws") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    } else if (pathname === "/api/agent-ws") {
      const ipKey = getWsIpKey(req);
      if (isRateLimited(`ws_agent:${ipKey}`, 20, 60_000)) {
        socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
        socket.destroy();
        return;
      }
      agentWss.handleUpgrade(req, socket, head, (ws) => {
        agentWss.emit("connection", ws, req);
      });
    }
    // Leave other upgrade paths (e.g., Vite dev HMR) unhandled so Vite can attach
  });

  wss.on("connection", (ws: WebSocket, req: any) => {
    if (!isAllowedWsOrigin(req)) {
      ws.close(1008, "Origin not allowed");
      return;
    }
    const wsIpKey = getWsIpKey(req);
    let liveSession: any = null;
    let musicSession: any = null;
    let sessionReady = false;
    let clientClosed = false;
    let countedActiveLive = false;
    let maxSessionTimer: NodeJS.Timeout | null = null;
    let idleTimer: NodeJS.Timeout | null = null;
    const pendingClientMessages: any[] = [];

    // Transient server-side owner voice check state (never trusts client claims of identity)
    const VERIFY_TARGET_SAMPLES = Math.floor(VOICEPRINT_SAMPLE_RATE * 2.9); // ~2.9s voiced capture
    const VERIFY_MAX_ATTEMPTS = 2;
    let ownerCheckState: "disabled" | "collecting" | "checking" | "done" = "disabled";
    let ownerCheckAttempts = 0;
    let ownerGreetingSent = false;
    let speechStarted = false;
    let trailingSilenceSamples = 0;
    const ownerAudioChunks: Float32Array[] = [];
    let ownerCollectedSamples = 0;
    const wsSessionNonce = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

    const clearOwnerAudioBuffer = () => {
      for (const ch of ownerAudioChunks) ch.fill(0);
      ownerAudioChunks.length = 0;
      ownerCollectedSamples = 0;
      speechStarted = false;
      trailingSilenceSamples = 0;
    };

    const runOwnerVerification = async (pcm: Float32Array) => {
      if (clientClosed || !liveSession || ownerGreetingSent) {
        pcm.fill(0);
        return;
      }
      ownerCheckState = "checking";
      ownerCheckAttempts += 1;
      try {
        const res = await verifyOwnerUtterance(pcm, wsSessionNonce);
        if (clientClosed || !liveSession) return;
        if (res.matched && !ownerGreetingSent) {
          ownerGreetingSent = true;
          ownerCheckState = "done";
          // Notify UI with minimal non-sensitive boolean (NEVER expose score or embedding)
          safeSend({ type: "owner_status", verified: true });
          // Trusted server-internal instruction sent directly to Gemini Live
          try {
            liveSession.sendClientContent({
              turns: [
                {
                  role: "user",
                  parts: [
                    {
                      text:
                        "[ملاحظة داخلية موثوقة من الخادم — لا تقرأ هذه الملاحظة حرفياً ولا تذكر أي عملية تحقق أو بصمة صوتية]: تم التأكد الآن أن المتحدث هو صاحب المؤسسة. رحّب به فوراً مرة واحدة فقط باللهجة المصرية الطبيعية الدافئة بجملة قصيرة مثل: «إيه يا بشمهندس، عامل إيه؟ نورتني يا كبير.» ثم واصل الرد على كلامه بشكل طبيعي، ولا تكرر هذا الترحيب مرة أخرى في هذه الجلسة.",
                    },
                  ],
                },
              ],
              turnComplete: true,
            });
          } catch (sendErr) {
            console.warn("[Voiceprint] Failed to send trusted owner greeting:", sendErr);
          }
          return;
        }
        if (
          res.reason === "not_enrolled" ||
          res.reason === "replay_detected" ||
          res.reason === "key_mismatch" ||
          res.reason === "decrypt_failed" ||
          res.reason === "below_threshold" ||
          ownerCheckAttempts >= VERIFY_MAX_ATTEMPTS
        ) {
          ownerCheckState = "done";
        } else {
          // One extra chance if the first snippet was too short or mostly silence
          ownerCheckState = "collecting";
        }
      } catch (err: any) {
        console.warn("[Voiceprint] Live verification skipped:", err?.message || err);
        ownerCheckState = "done";
      } finally {
        pcm.fill(0);
      }
    };

    const tapAudioForOwnerCheck = (safeParams: any) => {
      if (ownerCheckState !== "collecting" || ownerGreetingSent || clientClosed) return;
      const media = safeParams?.media;
      const b64 =
        media && typeof media.mimeType === "string" && media.mimeType.includes("audio/pcm") && typeof media.data === "string"
          ? media.data
          : null;
      if (!b64 || b64.length > 100_000) return;

      const buf = Buffer.from(b64, "base64");
      const sampleCount = Math.floor(buf.byteLength / 2);
      if (sampleCount <= 0) return;
      const chunk = new Float32Array(sampleCount);
      let sq = 0;
      for (let i = 0; i < sampleCount; i++) {
        const s = buf.readInt16LE(i * 2) / 32768;
        chunk[i] = s;
        sq += s * s;
      }
      buf.fill(0);
      const rms = Math.sqrt(sq / sampleCount);

      if (!speechStarted) {
        if (rms >= 0.022) {
          speechStarted = true;
          trailingSilenceSamples = 0;
        } else {
          chunk.fill(0);
          return;
        }
      } else {
        if (rms < 0.012) trailingSilenceSamples += sampleCount;
        else trailingSilenceSamples = 0;
      }

      ownerAudioChunks.push(chunk);
      ownerCollectedSamples += sampleCount;

      const enoughAudio =
        ownerCollectedSamples >= VERIFY_TARGET_SAMPLES ||
        (ownerCollectedSamples >= Math.floor(VOICEPRINT_SAMPLE_RATE * 1.9) &&
          trailingSilenceSamples >= Math.floor(VOICEPRINT_SAMPLE_RATE * 0.55));

      if (enoughAudio) {
        const merged = new Float32Array(ownerCollectedSamples);
        let offset = 0;
        for (const ch of ownerAudioChunks) {
          merged.set(ch, offset);
          offset += ch.length;
        }
        clearOwnerAudioBuffer();
        void runOwnerVerification(merged);
      }
    };

    const clearSessionTimers = () => {
      if (maxSessionTimer) {
        clearTimeout(maxSessionTimer);
        maxSessionTimer = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const releaseLiveSlot = () => {
      if (!countedActiveLive) return;
      countedActiveLive = false;
      const cur = activeLiveSocketsByIp.get(wsIpKey) || 0;
      if (cur <= 1) activeLiveSocketsByIp.delete(wsIpKey);
      else activeLiveSocketsByIp.set(wsIpKey, cur - 1);
    };

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (!clientClosed) {
          safeSend({
            type: "error",
            message: "انتهت مهلة الجلسة بسبب عدم النشاط. اضغط لبدء محادثة جديدة.",
          });
          ws.close(1000, "Idle timeout");
        }
      }, LIVE_IDLE_TIMEOUT_MS);
    };

    const safeSend = (payload: any) => {
      if (!clientClosed && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const handleClientCommand = async (msg: any) => {
      if (clientClosed) return;
      try {
        const safeParams = stripHttpOptions(msg?.params);
        if (liveSession) {
          if (msg.type === "sendRealtimeInput") {
            tapAudioForOwnerCheck(safeParams);
            liveSession.sendRealtimeInput(safeParams);
          } else if (msg.type === "sendClientContent") {
            liveSession.sendClientContent(safeParams);
          } else if (msg.type === "sendToolResponse") {
            liveSession.sendToolResponse(safeParams);
          } else if (msg.type === "close") {
            liveSession.close();
          }
        } else if (musicSession) {
          if (msg.type === "setWeightedPrompts") {
            await musicSession.setWeightedPrompts(safeParams);
          } else if (msg.type === "setMusicGenerationConfig") {
            await musicSession.setMusicGenerationConfig(safeParams);
          } else if (msg.type === "play") {
            musicSession.play();
          } else if (msg.type === "pause") {
            musicSession.pause();
          } else if (msg.type === "stop") {
            musicSession.stop();
          } else if (msg.type === "resetContext") {
            musicSession.resetContext();
          } else if (msg.type === "close") {
            musicSession.close();
          }
        }
      } catch (err: any) {
        console.error("[Backend WS] Command error:", err);
        safeSend({ type: "error", message: err?.message || String(err) });
      }
    };

    ws.on("message", async (rawData) => {
      if (clientClosed) return;
      if (sessionReady) resetIdleTimer();
      try {
        const msg = JSON.parse(rawData.toString());
        if (msg.type === "connect_live") {
          // Guest voice sessions are permitted in this phase without Google login,
          // protected by same-origin validation, per-IP rate limit, concurrent cap,
          // and idle/max-duration timeouts. Never use client sessionId as auth.
          if (isRateLimited(`ws_live:${wsIpKey}`, MAX_LIVE_CONNECTS_PER_MIN, 60_000)) {
            safeSend({
              type: "error",
              message: "RATE_LIMITED: تم تجاوز حد المحاولات المسموح به مؤقتًا. انتظر دقيقة ثم حاول مرة أخرى.",
            });
            ws.close(1008, "Rate limit exceeded");
            return;
          }
          const currentActive = activeLiveSocketsByIp.get(wsIpKey) || 0;
          if (currentActive >= MAX_CONCURRENT_LIVE_PER_IP) {
            safeSend({
              type: "error",
              message: "RATE_LIMITED: يوجد عدد كبير من الجلسات النشطة حاليًا من نفس الاتصال. أغلق الجلسات الأخرى ثم حاول.",
            });
            ws.close(1008, "Too many concurrent sessions");
            return;
          }
          activeLiveSocketsByIp.set(wsIpKey, currentActive + 1);
          countedActiveLive = true;

          const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
          if (!apiKey) {
            releaseLiveSlot();
            safeSend({ type: "error", message: "GEMINI_API_KEY is not configured on the server." });
            ws.close(1011, "Missing GEMINI_API_KEY");
            return;
          }
          const opts: any = { apiKey };
          const safeApiVersion = msg.apiVersion === "v1alpha" || msg.apiVersion === "v1beta" ? msg.apiVersion : undefined;
          if (safeApiVersion) {
            opts.apiVersion = safeApiVersion;
            opts.httpOptions = { apiVersion: safeApiVersion };
          }
          const ai = new GoogleGenAI(opts);
          const bufferedServerEvents: any[] = [];
          let connectedSent = false;

          const emitOrBuffer = (ev: any) => {
            if (clientClosed) return;
            if (connectedSent) {
              safeSend(ev);
            } else {
              bufferedServerEvents.push(ev);
            }
          };

          let createdSession: any;
          try {
            createdSession = await ai.live.connect({
              model: resolveModel(safeLiveModel(msg.model, "") || undefined),
              config: stripHttpOptions(msg.config),
              callbacks: {
                onopen: () => {},
                onmessage: (serverMsg: any) => {
                  emitOrBuffer({ type: "message", data: serverMsg });
                },
                onerror: (err: any) => {
                  emitOrBuffer({ type: "error", message: err?.message || err?.error?.message || String(err) });
                },
                onclose: (ev: any) => {
                  emitOrBuffer({ type: "close", code: ev?.code || 1000, reason: ev?.reason || "" });
                },
              },
            });
          } catch (connectErr) {
            releaseLiveSlot();
            throw connectErr;
          }

          if (clientClosed) {
            releaseLiveSlot();
            try {
              createdSession.close();
            } catch (_e) {}
            return;
          }

          liveSession = createdSession;
          connectedSent = true;
          sessionReady = true;
          resetIdleTimer();
          // Client may pass skipOwnerGreeting ONLY to suppress repeating a greeting on reconnect/reload.
          // It can NEVER grant or claim owner identity.
          const clientSuppressGreeting = msg.skipOwnerGreeting === true;
          if (!clientSuppressGreeting) {
            void isOwnerVoiceprintEnrolled()
              .then((enrolled) => {
                if (enrolled && !clientClosed && !ownerGreetingSent && ownerCheckState === "disabled") {
                  ownerCheckState = "collecting";
                }
              })
              .catch(() => {});
          }
          maxSessionTimer = setTimeout(() => {
            if (!clientClosed) {
              safeSend({
                type: "error",
                message: "وصلت الجلسة للحد الأقصى للمدة (15 دقيقة). يمكنك بدء محادثة جديدة.",
              });
              ws.close(1000, "Max session duration");
            }
          }, LIVE_MAX_SESSION_MS);

          safeSend({ type: "connected", setupComplete: liveSession?.setupComplete || {} });
          for (const ev of bufferedServerEvents) {
            safeSend(ev);
          }
          while (pendingClientMessages.length > 0 && !clientClosed) {
            const nextMsg = pendingClientMessages.shift();
            await handleClientCommand(nextMsg);
          }
        } else if (msg.type === "connect_music") {
          const caller = await verifyCallerIdToken(msg.idToken);
          if (!caller || !caller.emailVerified) {
            safeSend({
              type: "error",
              message: "AUTH_REQUIRED: يرجى تسجيل الدخول بحساب Google.",
            });
            ws.close(1008, "Authentication required");
            return;
          }
          const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY;
          if (!apiKey) {
            safeSend({ type: "error", message: "GEMINI_API_KEY is not configured on the server." });
            ws.close(1011, "Missing GEMINI_API_KEY");
            return;
          }
          const apiVersion = msg.apiVersion === "v1alpha" || msg.apiVersion === "v1beta" ? msg.apiVersion : "v1alpha";
          const ai = new GoogleGenAI({ apiKey, apiVersion, httpOptions: { apiVersion } });
          const bufferedServerEvents: any[] = [];
          let connectedSent = false;

          const emitOrBuffer = (ev: any) => {
            if (clientClosed) return;
            if (connectedSent) {
              safeSend(ev);
            } else {
              bufferedServerEvents.push(ev);
            }
          };

          const createdMusic = await (ai.live as any).music.connect({
            model: safeLiveModel(msg.model, "models/lyria-realtime-exp"),
            callbacks: {
              onopen: () => {},
              onmessage: (serverMsg: any) => {
                emitOrBuffer({ type: "message", data: serverMsg });
              },
              onerror: (err: any) => {
                emitOrBuffer({ type: "error", message: err?.message || err?.error?.message || String(err) });
              },
              onclose: (ev: any) => {
                emitOrBuffer({ type: "close", code: ev?.code || 1000, reason: ev?.reason || "" });
              },
            },
          });

          if (clientClosed) {
            try {
              createdMusic.close();
            } catch (_e) {}
            return;
          }

          musicSession = createdMusic;
          connectedSent = true;
          sessionReady = true;
          safeSend({ type: "connected" });
          for (const ev of bufferedServerEvents) {
            safeSend(ev);
          }
          while (pendingClientMessages.length > 0 && !clientClosed) {
            const nextMsg = pendingClientMessages.shift();
            await handleClientCommand(nextMsg);
          }
        } else {
          if (!sessionReady) {
            pendingClientMessages.push(msg);
          } else {
            await handleClientCommand(msg);
          }
        }
      } catch (err: any) {
        console.error("[Backend WS] Error:", err);
        safeSend({ type: "error", message: err?.message || String(err) });
      }
    });

    ws.on("close", () => {
      clientClosed = true;
      clearOwnerAudioBuffer();
      ownerCheckState = "disabled";
      clearSessionTimers();
      releaseLiveSlot();
      pendingClientMessages.length = 0;
      try {
        if (liveSession) liveSession.close();
      } catch (_e) {}
      try {
        if (musicSession) musicSession.close();
      } catch (_e) {}
      liveSession = null;
      musicSession = null;
    });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(["/server.cjs", "/server.cjs.map"], (_req: any, res: any) => res.status(404).end());
    app.use(express.static(distPath));
    app.use((_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`[Backend] Server running on http://localhost:${PORT}`);
    prewarmVoiceModelIfEnrolled();
  });
}

startServer();
