/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Server-side Personal Voice Recognition engine.
 *
 * Security & privacy design:
 * - Runs 100% locally on Node.js CPU using @huggingface/transformers (Xenova/wavlm-base-plus-sv).
 *   Zero user audio ever leaves this server.
 * - Produces real 512-dimensional X-Vector speaker embeddings (NOT pitch or STT heuristics).
 * - Never persists raw audio recordings (PCM16 buffers exist only transiently in RAM and are zeroed after use).
 * - Encrypts the stored speaker embedding with AES-256-GCM before storing in server-only Firestore
 *   (`private_server_config/owner_voiceprint`, blocked from all browsers by default-deny firestore.rules).
 * - Never returns embeddings, ciphertext, IV, auth tags, or similarity scores to the browser.
 * - Strictly for personalized greeting ONLY — never grants authentication, session access, or admin rights.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  getApp as getAdminApp,
  getApps as getAdminApps,
  initializeApp as initAdminApp,
} from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export const VOICEPRINT_SAMPLE_RATE = 16000;
export const MIN_ENROLL_SAMPLES = 3;
export const MAX_ENROLL_SAMPLES = 5;
export const DEFAULT_MATCH_THRESHOLD = 0.78;
export const MIN_MATCH_THRESHOLD = 0.65;
export const MAX_MATCH_THRESHOLD = 0.95;

const MODEL_ID = "Xenova/wavlm-base-plus-sv";
const FIRESTORE_COLLECTION = "private_server_config";
const FIRESTORE_DOC_ID = "owner_voiceprint";
const MAX_AUDIO_DURATION_SEC = 10;
const MAX_AUDIO_SAMPLES = VOICEPRINT_SAMPLE_RATE * MAX_AUDIO_DURATION_SEC;
const MIN_ENROLL_DURATION_SEC = 1.6;
const MIN_VERIFY_DURATION_SEC = 1.5;
const MIN_ENROLL_VOICED_SEC = 0.95;
const MIN_VERIFY_VOICED_SEC = 0.85;
const MIN_PAIRWISE_CONSISTENCY = 0.58;
const REPLAY_TTL_MS = 30 * 60 * 1000;
const MAX_REPLAY_ENTRIES = 500;
const RECORD_VERSION = 1;

export interface AudioQualityReport {
  ok: boolean;
  reason?: string;
  durationSec: number;
  voicedSec: number;
  rms: number;
  clipRatio: number;
  voicedRatio: number;
  zcr: number;
  crestFactor: number;
  energyVarianceRatio: number;
  highFreqRatio: number;
  livenessOk: boolean;
}

export interface EncryptedVoiceprintDoc {
  version: number;
  modelId: string;
  threshold: number;
  sampleCount: number;
  enrolledAt: string;
  updatedAt: string;
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
  keyFingerprint: string;
}

interface DecryptedVoiceprintPayload {
  modelId: string;
  centroid: number[];
  samples: number[][];
  enrolledAt: string;
}

export interface VoiceprintStatusSummary {
  enrolled: boolean;
  sampleCount: number;
  threshold: number;
  enrolledAt: string | null;
  updatedAt: string | null;
  storageMode: "firestore" | "memory" | "none";
  ephemeralKey: boolean;
  modelReady: boolean;
  modelLoading: boolean;
  modelId: string;
  keyMismatch: boolean;
}

export interface EnrollResult {
  ok: boolean;
  error?: string;
  arabicError?: string;
  sampleCount?: number;
  threshold?: number;
  enrolledAt?: string;
  storageMode?: "firestore" | "memory";
  ephemeralKey?: boolean;
  consistencyScore?: number;
  sampleQualities?: Array<{ index: number; ok: boolean; reason?: string; durationSec: number; voicedSec: number }>;
}

export interface VerifyResult {
  matched: boolean;
  qualityOk: boolean;
  livenessOk: boolean;
  replayDetected: boolean;
  reason: string;
  /** Internal server-only diagnostic score — NEVER forward to browser clients. */
  internalScore?: number;
  internalThreshold?: number;
}

// ---------------------------------------------------------------------------
// Firebase Admin & Storage Configuration
// ---------------------------------------------------------------------------

let configuredProjectId = "";
let configuredDatabaseId = "";
try {
  const cfgPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(cfgPath)) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    if (typeof cfg?.projectId === "string" && cfg.projectId && cfg.projectId !== "remixed-project-id") {
      configuredProjectId = cfg.projectId;
    }
    if (typeof cfg?.firestoreDatabaseId === "string" && cfg.firestoreDatabaseId.trim()) {
      configuredDatabaseId = cfg.firestoreDatabaseId.trim();
    }
  }
} catch (err) {
  console.warn("[VoiceBiometrics] Failed to read firebase-applet-config.json:", err);
}

function getAdminFirestore() {
  if (!configuredProjectId) return null;
  const app = getAdminApps().length
    ? getAdminApp()
    : initAdminApp({ projectId: configuredProjectId });
  return configuredDatabaseId ? getFirestore(app, configuredDatabaseId) : getFirestore(app);
}

// In-memory encrypted fallback store (used only if Firestore Admin credentials are unavailable in local preview)
let memoryEncryptedDoc: EncryptedVoiceprintDoc | null = null;
let cachedStorageMode: "firestore" | "memory" | "none" = "none";
let cachedDocMeta: {
  doc: EncryptedVoiceprintDoc | null;
  fetchedAt: number;
  storageMode: "firestore" | "memory" | "none";
} | null = null;
const META_CACHE_TTL_MS = 15_000;

// ---------------------------------------------------------------------------
// AES-256-GCM Encryption Key Management
// ---------------------------------------------------------------------------

let ephemeralKeyBytes: Buffer | null = null;

function resolveEncryptionKey(): { key: Buffer; ephemeral: boolean; fingerprint: string } {
  const envSecret = (process.env.VOICEPRINT_ENCRYPTION_KEY || "").trim();
  let key: Buffer;
  let ephemeral = false;
  if (envSecret.length >= 16) {
    key = crypto.createHash("sha256").update(envSecret, "utf8").digest();
  } else {
    if (!ephemeralKeyBytes) {
      ephemeralKeyBytes = crypto.randomBytes(32);
      console.warn(
        "[VoiceBiometrics] VOICEPRINT_ENCRYPTION_KEY is not set. Using ephemeral in-memory key; voiceprint will require re-enrollment after server restart."
      );
    }
    key = ephemeralKeyBytes;
    ephemeral = true;
  }
  const fingerprint = crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
  return { key, ephemeral, fingerprint };
}

export function encryptVoiceprintPayload(payload: DecryptedVoiceprintPayload): {
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
  keyFingerprint: string;
  ephemeralKey: boolean;
} {
  const { key, ephemeral, fingerprint } = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  plaintext.fill(0);
  return {
    ivB64: iv.toString("base64"),
    authTagB64: authTag.toString("base64"),
    ciphertextB64: encrypted.toString("base64"),
    keyFingerprint: fingerprint,
    ephemeralKey: ephemeral,
  };
}

export function decryptVoiceprintDoc(doc: EncryptedVoiceprintDoc): {
  payload: DecryptedVoiceprintPayload | null;
  keyMismatch: boolean;
} {
  const { key, fingerprint } = resolveEncryptionKey();
  try {
    const iv = Buffer.from(doc.ivB64, "base64");
    const authTag = Buffer.from(doc.authTagB64, "base64");
    const ciphertext = Buffer.from(doc.ciphertextB64, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString("utf8")) as DecryptedVoiceprintPayload;
    decrypted.fill(0);
    if (
      !parsed ||
      !Array.isArray(parsed.centroid) ||
      parsed.centroid.length < 64 ||
      !Array.isArray(parsed.samples)
    ) {
      return { payload: null, keyMismatch: false };
    }
    return { payload: parsed, keyMismatch: false };
  } catch {
    return {
      payload: null,
      keyMismatch: Boolean(doc.keyFingerprint && doc.keyFingerprint !== fingerprint),
    };
  }
}

// ---------------------------------------------------------------------------
// Local Model Loader (@huggingface/transformers + Xenova/wavlm-base-plus-sv)
// ---------------------------------------------------------------------------

interface ModelBundle {
  featureExtractor: any;
  model: any;
}

let modelBundle: ModelBundle | null = null;
let modelLoadPromise: Promise<ModelBundle> | null = null;
let modelLoading = false;

async function ensureModelLoaded(): Promise<ModelBundle> {
  if (modelBundle) return modelBundle;
  if (modelLoadPromise) return modelLoadPromise;

  modelLoading = true;
  modelLoadPromise = (async () => {
    try {
      const transformers = await import("@huggingface/transformers");
      const { AutoFeatureExtractor, AutoModel, env } = transformers;
      // Store weights outside any HTTP-served static directory
      const cacheDir = path.join(process.cwd(), "models", "hf-cache");
      if (!fs.existsSync(cacheDir)) {
        fs.mkdirSync(cacheDir, { recursive: true });
      }
      env.cacheDir = cacheDir;
      env.allowLocalModels = true;
      env.allowRemoteModels = true;

      const [featureExtractor, model] = await Promise.all([
        AutoFeatureExtractor.from_pretrained(MODEL_ID),
        AutoModel.from_pretrained(MODEL_ID, { dtype: "q8" }),
      ]);

      modelBundle = { featureExtractor, model };
      return modelBundle;
    } finally {
      modelLoading = false;
      if (!modelBundle) {
        modelLoadPromise = null;
      }
    }
  })();

  return modelLoadPromise;
}

/** Optional background pre-warm so first voice check does not wait for download. */
export function prewarmVoiceModelIfEnrolled(): void {
  void loadStoredDoc()
    .then(({ doc }) => {
      if (doc && !modelBundle && !modelLoadPromise) {
        void ensureModelLoaded().catch((err) => {
          console.warn("[VoiceBiometrics] Model pre-warm skipped:", err?.message || err);
        });
      }
    })
    .catch(() => {});
}

// ---------------------------------------------------------------------------
// Audio Decoding, Normalization, Quality & Acoustic Liveness Checks
// ---------------------------------------------------------------------------

export function decodePcm16Base64ToFloat32(base64: string): Float32Array {
  if (typeof base64 !== "string" || !base64.trim()) {
    throw new Error("EMPTY_AUDIO");
  }
  const clean = base64.trim();
  // Hard cap: ~10 seconds of 16kHz mono PCM16 = 320,000 bytes (~427 KB base64)
  if (clean.length > 460_000) {
    throw new Error("AUDIO_TOO_LARGE");
  }
  const buf = Buffer.from(clean, "base64");
  const sampleCount = Math.min(Math.floor(buf.byteLength / 2), MAX_AUDIO_SAMPLES);
  if (sampleCount <= 0) {
    throw new Error("EMPTY_AUDIO");
  }
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = buf.readInt16LE(i * 2) / 32768;
  }
  buf.fill(0);
  return out;
}

export function normalizeAndTrimAudio(pcm: Float32Array): Float32Array {
  if (pcm.length === 0) return pcm;
  // Remove DC offset
  let mean = 0;
  for (let i = 0; i < pcm.length; i++) mean += pcm[i];
  mean /= pcm.length;

  const centered = new Float32Array(pcm.length);
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] - mean;
    centered[i] = v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }

  // Trim leading/trailing silence using 20ms frames
  const frameLen = 320; // 20ms at 16kHz
  const numFrames = Math.floor(centered.length / frameLen);
  if (numFrames > 4) {
    let firstVoiced = 0;
    let lastVoiced = numFrames - 1;
    const frameThresh = Math.max(0.008, peak * 0.08);
    const isFrameLoud = (idx: number) => {
      let sq = 0;
      const start = idx * frameLen;
      for (let j = 0; j < frameLen; j++) {
        const s = centered[start + j];
        sq += s * s;
      }
      return Math.sqrt(sq / frameLen) >= frameThresh;
    };
    while (firstVoiced < numFrames && !isFrameLoud(firstVoiced)) firstVoiced++;
    while (lastVoiced > firstVoiced && !isFrameLoud(lastVoiced)) lastVoiced--;

    if (firstVoiced < lastVoiced) {
      const padFrames = 4; // 80ms context pad
      const startSample = Math.max(0, (firstVoiced - padFrames) * frameLen);
      const endSample = Math.min(centered.length, (lastVoiced + padFrames + 1) * frameLen);
      const trimmed = centered.subarray(startSample, endSample);
      const copy = new Float32Array(trimmed.length);
      copy.set(trimmed);
      // Soft peak normalize only if very quiet (avoid amplifying pure noise)
      if (peak > 0.025 && peak < 0.85) {
        const gain = Math.min(3.5, 0.88 / peak);
        for (let i = 0; i < copy.length; i++) copy[i] *= gain;
      }
      return copy;
    }
  }

  return centered;
}

/**
 * Evaluates real recording quality plus conservative software-only acoustic liveness signals.
 * Note: Software-only liveness cannot guarantee 100% defense against studio replay or AI cloning.
 */
export function analyzeAudioQuality(
  pcm: Float32Array,
  mode: "enroll" | "verify"
): AudioQualityReport {
  const durationSec = pcm.length / VOICEPRINT_SAMPLE_RATE;
  const minDur = mode === "enroll" ? MIN_ENROLL_DURATION_SEC : MIN_VERIFY_DURATION_SEC;
  const minVoicedSec = mode === "enroll" ? MIN_ENROLL_VOICED_SEC : MIN_VERIFY_VOICED_SEC;

  if (pcm.length === 0 || durationSec < minDur) {
    return {
      ok: false,
      reason: "التسجيل قصير جداً. يرجى التحدث لمدة ثانيتين إلى أربع ثوانٍ.",
      durationSec,
      voicedSec: 0,
      rms: 0,
      clipRatio: 0,
      voicedRatio: 0,
      zcr: 0,
      crestFactor: 0,
      energyVarianceRatio: 0,
      highFreqRatio: 0,
      livenessOk: false,
    };
  }

  let sumSq = 0;
  let peak = 0;
  let clipped = 0;
  let zeroCrossings = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    sumSq += v * v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
    if (av >= 0.985) clipped++;
    if (i > 0 && ((pcm[i - 1] >= 0 && v < 0) || (pcm[i - 1] < 0 && v >= 0))) {
      zeroCrossings++;
    }
  }

  const rms = Math.sqrt(sumSq / pcm.length);
  const clipRatio = clipped / pcm.length;
  const zcr = zeroCrossings / pcm.length;
  const crestFactor = rms > 1e-6 ? peak / rms : 0;

  // Frame-level VAD & dynamic range check (20ms frames)
  const frameLen = 320;
  const numFrames = Math.floor(pcm.length / frameLen);
  const frameRms: number[] = [];
  let voicedFrames = 0;
  const vadFloor = Math.max(0.012, rms * 0.45);
  for (let f = 0; f < numFrames; f++) {
    const start = f * frameLen;
    let fSq = 0;
    for (let j = 0; j < frameLen; j++) {
      const s = pcm[start + j];
      fSq += s * s;
    }
    const r = Math.sqrt(fSq / frameLen);
    frameRms.push(r);
    if (r >= vadFloor && r >= 0.015) voicedFrames++;
  }
  const voicedSec = (voicedFrames * frameLen) / VOICEPRINT_SAMPLE_RATE;
  const voicedRatio = numFrames > 0 ? voicedFrames / numFrames : 0;

  // Energy variance across frames (distinguishes natural speech prosody from flat static/tone loops)
  const meanFrameRms =
    frameRms.length > 0 ? frameRms.reduce((a, b) => a + b, 0) / frameRms.length : 0;
  const varFrameRms =
    frameRms.length > 0
      ? frameRms.reduce((a, b) => a + (b - meanFrameRms) * (b - meanFrameRms), 0) / frameRms.length
      : 0;
  const energyVarianceRatio = meanFrameRms > 1e-6 ? Math.sqrt(varFrameRms) / meanFrameRms : 0;

  // Lightweight high-frequency energy ratio via first-difference energy (approx proxy for band-limited replay)
  let diffSq = 0;
  for (let i = 1; i < pcm.length; i++) {
    const d = pcm[i] - pcm[i - 1];
    diffSq += d * d;
  }
  const highFreqRatio = sumSq > 1e-8 ? Math.sqrt(diffSq / (2 * sumSq)) : 0;

  // Conservative liveness check (avoids false rejects on normal phone mics while blocking flat noise/tones/brick-walled clips)
  const livenessOk =
    energyVarianceRatio >= 0.14 &&
    highFreqRatio >= 0.06 &&
    highFreqRatio <= 0.92 &&
    crestFactor >= 1.65;

  if (rms < 0.014 || peak < 0.045) {
    return {
      ok: false,
      reason: "مستوى الصوت منخفض جداً. اقترب من الميكروفون وتحدث بصوت واضح.",
      durationSec,
      voicedSec,
      rms,
      clipRatio,
      voicedRatio,
      zcr,
      crestFactor,
      energyVarianceRatio,
      highFreqRatio,
      livenessOk,
    };
  }
  if (clipRatio > 0.06) {
    return {
      ok: false,
      reason: "الصوت مشوّه أو مرتفع جداً (Clipping). ابتعد قليلاً عن الميكروفون.",
      durationSec,
      voicedSec,
      rms,
      clipRatio,
      voicedRatio,
      zcr,
      crestFactor,
      energyVarianceRatio,
      highFreqRatio,
      livenessOk,
    };
  }
  if (voicedSec < minVoicedSec || voicedRatio < 0.2) {
    return {
      ok: false,
      reason: "كمية الكلام الفعلي غير كافية. يرجى نطق جملة طبيعية واضحة.",
      durationSec,
      voicedSec,
      rms,
      clipRatio,
      voicedRatio,
      zcr,
      crestFactor,
      energyVarianceRatio,
      highFreqRatio,
      livenessOk,
    };
  }
  if (zcr > 0.42 || zcr < 0.008) {
    return {
      ok: false,
      reason: "التسجيل يحتوي على ضوضاء أو إشارة غير طبيعية بدلاً من صوت كلامي.",
      durationSec,
      voicedSec,
      rms,
      clipRatio,
      voicedRatio,
      zcr,
      crestFactor,
      energyVarianceRatio,
      highFreqRatio,
      livenessOk,
    };
  }

  return {
    ok: true,
    durationSec,
    voicedSec,
    rms,
    clipRatio,
    voicedRatio,
    zcr,
    crestFactor,
    energyVarianceRatio,
    highFreqRatio,
    livenessOk,
  };
}

// ---------------------------------------------------------------------------
// Bounded Replay Fingerprint Guard (Blocks exact / near-identical re-submission)
// ---------------------------------------------------------------------------

interface ReplayEntry {
  createdAt: number;
  sessionKey: string;
}
const recentAudioHashes = new Map<string, ReplayEntry>();

function pruneReplayCache(now: number): void {
  for (const [k, v] of recentAudioHashes.entries()) {
    if (now - v.createdAt > REPLAY_TTL_MS) {
      recentAudioHashes.delete(k);
    }
  }
  while (recentAudioHashes.size > MAX_REPLAY_ENTRIES) {
    const oldestKey = recentAudioHashes.keys().next().value;
    if (oldestKey === undefined) break;
    recentAudioHashes.delete(oldestKey);
  }
}

/**
 * Produces a quantized perceptual envelope hash so identical or trivially gain-scaled
 * replays of the same recording are flagged and rejected for owner verification.
 */
function computeEnvelopeHash(pcm: Float32Array): string {
  const bins = 64;
  const binLen = Math.max(1, Math.floor(pcm.length / bins));
  const rawBins: number[] = [];
  let maxBin = 0;
  for (let b = 0; b < bins; b++) {
    const start = b * binLen;
    const end = Math.min(pcm.length, start + binLen);
    let sq = 0;
    for (let i = start; i < end; i++) sq += pcm[i] * pcm[i];
    const r = Math.sqrt(sq / Math.max(1, end - start));
    rawBins.push(r);
    if (r > maxBin) maxBin = r;
  }
  const quantized = rawBins.map((r) => Math.min(15, Math.floor((r / (maxBin || 1)) * 16)));
  return crypto.createHash("sha256").update(Buffer.from(quantized)).digest("hex");
}

function checkAndRecordReplayHash(pcm: Float32Array, sessionKey: string): boolean {
  const now = Date.now();
  pruneReplayCache(now);
  const hash = computeEnvelopeHash(pcm);
  const existing = recentAudioHashes.get(hash);
  if (existing && now - existing.createdAt <= REPLAY_TTL_MS) {
    return true; // Replay detected!
  }
  recentAudioHashes.set(hash, { createdAt: now, sessionKey });
  return false;
}

// ---------------------------------------------------------------------------
// Embedding Extraction & Cosine Similarity
// ---------------------------------------------------------------------------

function l2Normalize(vec: Float32Array | number[]): number[] {
  let sq = 0;
  for (let i = 0; i < vec.length; i++) sq += vec[i] * vec[i];
  const norm = Math.sqrt(sq) || 1;
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function computeCentroid(vectors: number[][]): number[] {
  const dim = vectors[0].length;
  const sum = new Array<number>(dim).fill(0);
  for (const vec of vectors) {
    for (let i = 0; i < dim; i++) sum[i] += vec[i];
  }
  return l2Normalize(sum.map((v) => v / vectors.length));
}

export async function extractSpeakerEmbedding(pcmFloat32: Float32Array): Promise<number[]> {
  const bundle = await ensureModelLoaded();
  const inputs = await bundle.featureExtractor(pcmFloat32);
  const output = await bundle.model(inputs);
  const rawEmbeddings = output?.embeddings;
  if (!rawEmbeddings?.data || !rawEmbeddings.data.length) {
    throw new Error("MODEL_EMPTY_EMBEDDING");
  }
  const normalized = l2Normalize(rawEmbeddings.data as Float32Array);
  return normalized;
}

// ---------------------------------------------------------------------------
// Storage Operations (Firestore Admin primary + encrypted memory fallback)
// ---------------------------------------------------------------------------

async function loadStoredDoc(forceRefresh = false): Promise<{
  doc: EncryptedVoiceprintDoc | null;
  storageMode: "firestore" | "memory" | "none";
}> {
  const now = Date.now();
  if (!forceRefresh && cachedDocMeta && now - cachedDocMeta.fetchedAt < META_CACHE_TTL_MS) {
    return { doc: cachedDocMeta.doc, storageMode: cachedDocMeta.storageMode };
  }

  try {
    const db = getAdminFirestore();
    if (db) {
      const snap = await db.collection(FIRESTORE_COLLECTION).doc(FIRESTORE_DOC_ID).get();
      if (snap.exists) {
        const data = snap.data() as EncryptedVoiceprintDoc;
        if (data && typeof data.ciphertextB64 === "string" && typeof data.ivB64 === "string") {
          cachedStorageMode = "firestore";
          cachedDocMeta = { doc: data, fetchedAt: now, storageMode: "firestore" };
          return { doc: data, storageMode: "firestore" };
        }
      }
      // Firestore reachable and empty
      if (memoryEncryptedDoc) {
        cachedStorageMode = "memory";
        cachedDocMeta = { doc: memoryEncryptedDoc, fetchedAt: now, storageMode: "memory" };
        return { doc: memoryEncryptedDoc, storageMode: "memory" };
      }
      cachedStorageMode = "none";
      cachedDocMeta = { doc: null, fetchedAt: now, storageMode: "none" };
      return { doc: null, storageMode: "none" };
    }
  } catch (err: any) {
    console.warn("[VoiceBiometrics] Firestore read unavailable, using encrypted memory store:", err?.message || err);
  }

  const mode = memoryEncryptedDoc ? "memory" : "none";
  cachedStorageMode = mode;
  cachedDocMeta = { doc: memoryEncryptedDoc, fetchedAt: now, storageMode: mode };
  return { doc: memoryEncryptedDoc, storageMode: mode };
}

async function saveStoredDoc(doc: EncryptedVoiceprintDoc): Promise<"firestore" | "memory"> {
  try {
    const db = getAdminFirestore();
    if (db) {
      await db.collection(FIRESTORE_COLLECTION).doc(FIRESTORE_DOC_ID).set(doc);
      memoryEncryptedDoc = null;
      cachedStorageMode = "firestore";
      cachedDocMeta = { doc, fetchedAt: Date.now(), storageMode: "firestore" };
      return "firestore";
    }
  } catch (err: any) {
    console.warn("[VoiceBiometrics] Firestore write unavailable, falling back to encrypted memory store:", err?.message || err);
  }
  memoryEncryptedDoc = doc;
  cachedStorageMode = "memory";
  cachedDocMeta = { doc, fetchedAt: Date.now(), storageMode: "memory" };
  return "memory";
}

export async function deleteOwnerVoiceprint(): Promise<{ deleted: boolean; storageMode: "firestore" | "memory" | "none" }> {
  memoryEncryptedDoc = null;
  let firestoreDeleted = false;
  try {
    const db = getAdminFirestore();
    if (db) {
      await db.collection(FIRESTORE_COLLECTION).doc(FIRESTORE_DOC_ID).delete();
      firestoreDeleted = true;
    }
  } catch (err: any) {
    console.warn("[VoiceBiometrics] Firestore delete warning:", err?.message || err);
  }
  cachedStorageMode = "none";
  cachedDocMeta = { doc: null, fetchedAt: Date.now(), storageMode: "none" };
  return {
    deleted: true,
    storageMode: firestoreDeleted ? "firestore" : "none",
  };
}

export function clampThreshold(raw: unknown): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MATCH_THRESHOLD;
  return Math.max(MIN_MATCH_THRESHOLD, Math.min(MAX_MATCH_THRESHOLD, Math.round(num * 100) / 100));
}

// ---------------------------------------------------------------------------
// Public Server API
// ---------------------------------------------------------------------------

export async function isOwnerVoiceprintEnrolled(): Promise<boolean> {
  const { doc } = await loadStoredDoc();
  return Boolean(doc);
}

export async function getOwnerVoiceprintStatus(): Promise<VoiceprintStatusSummary> {
  const { doc, storageMode } = await loadStoredDoc(true);
  const { ephemeral } = resolveEncryptionKey();
  if (!doc) {
    return {
      enrolled: false,
      sampleCount: 0,
      threshold: DEFAULT_MATCH_THRESHOLD,
      enrolledAt: null,
      updatedAt: null,
      storageMode: "none",
      ephemeralKey: ephemeral,
      modelReady: Boolean(modelBundle),
      modelLoading,
      modelId: MODEL_ID,
      keyMismatch: false,
    };
  }
  const dec = decryptVoiceprintDoc(doc);
  return {
    enrolled: true,
    sampleCount: doc.sampleCount || 0,
    threshold: clampThreshold(doc.threshold),
    enrolledAt: doc.enrolledAt || null,
    updatedAt: doc.updatedAt || null,
    storageMode: storageMode === "none" ? cachedStorageMode : storageMode,
    ephemeralKey: ephemeral,
    modelReady: Boolean(modelBundle),
    modelLoading,
    modelId: doc.modelId || MODEL_ID,
    keyMismatch: dec.keyMismatch,
  };
}

export async function updateVoiceprintThreshold(newThreshold: unknown): Promise<{
  ok: boolean;
  threshold?: number;
  error?: string;
}> {
  const { doc } = await loadStoredDoc(true);
  if (!doc) {
    return { ok: false, error: "لا توجد بصمة صوتية مسجلة حالياً." };
  }
  const clamped = clampThreshold(newThreshold);
  const updated: EncryptedVoiceprintDoc = {
    ...doc,
    threshold: clamped,
    updatedAt: new Date().toISOString(),
  };
  await saveStoredDoc(updated);
  return { ok: true, threshold: clamped };
}

/**
 * Enrolls the business owner's voice from 3–5 raw PCM16 16kHz base64 samples.
 * All audio buffers are processed in RAM and zeroed immediately after extraction.
 */
export async function enrollOwnerSamples(
  base64Samples: string[],
  options?: { threshold?: number }
): Promise<EnrollResult> {
  if (!Array.isArray(base64Samples)) {
    return {
      ok: false,
      error: "INVALID_SAMPLES",
      arabicError: "يجب إرسال عينات صوتية صالحة للتسجيل.",
    };
  }
  if (base64Samples.length < MIN_ENROLL_SAMPLES || base64Samples.length > MAX_ENROLL_SAMPLES) {
    return {
      ok: false,
      error: "SAMPLE_COUNT_INVALID",
      arabicError: `يرجى تسجيل من ${MIN_ENROLL_SAMPLES} إلى ${MAX_ENROLL_SAMPLES} عينات صوتية واضحة.`,
    };
  }

  const decodedSamples: Float32Array[] = [];
  const sampleQualities: NonNullable<EnrollResult["sampleQualities"]> = [];

  try {
    for (let i = 0; i < base64Samples.length; i++) {
      let decoded: Float32Array;
      try {
        decoded = decodePcm16Base64ToFloat32(base64Samples[i]);
      } catch {
        return {
          ok: false,
          error: "DECODE_FAILED",
          arabicError: `تعذر قراءة العينة الصوتية رقم ${i + 1}. يرجى إعادة تسجيلها.`,
        };
      }
      const normalized = normalizeAndTrimAudio(decoded);
      decoded.fill(0);
      const q = analyzeAudioQuality(normalized, "enroll");
      sampleQualities.push({
        index: i + 1,
        ok: q.ok,
        reason: q.reason,
        durationSec: Math.round(q.durationSec * 100) / 100,
        voicedSec: Math.round(q.voicedSec * 100) / 100,
      });
      if (!q.ok) {
        normalized.fill(0);
        return {
          ok: false,
          error: "QUALITY_REJECTED",
          arabicError: `العينة رقم ${i + 1}: ${q.reason}`,
          sampleQualities,
        };
      }
      decodedSamples.push(normalized);
    }

    // Extract real speaker embeddings for all samples using local WavLM X-Vector ONNX model
    const embeddings: number[][] = [];
    for (const pcm of decodedSamples) {
      const emb = await extractSpeakerEmbedding(pcm);
      embeddings.push(emb);
    }

    // Check pairwise speaker consistency so mismatched voices/noisy clips are caught early
    let minPair = 1;
    let sumPair = 0;
    let pairCount = 0;
    for (let i = 0; i < embeddings.length; i++) {
      for (let j = i + 1; j < embeddings.length; j++) {
        const sim = cosineSimilarity(embeddings[i], embeddings[j]);
        if (sim < minPair) minPair = sim;
        sumPair += sim;
        pairCount++;
      }
    }
    const meanPair = pairCount > 0 ? sumPair / pairCount : 1;
    if (meanPair < MIN_PAIRWISE_CONSISTENCY) {
      return {
        ok: false,
        error: "INCONSISTENT_SAMPLES",
        arabicError:
          "العينات الصوتية غير متطابقة بشكل كافٍ. تأكد من تسجيل جميع العينات بنفس الصوت وفي بيئة هادئة ثم أعد المحاولة.",
        consistencyScore: Math.round(meanPair * 100) / 100,
        sampleQualities,
      };
    }

    const centroid = computeCentroid(embeddings);
    const nowIso = new Date().toISOString();
    const threshold = clampThreshold(options?.threshold ?? DEFAULT_MATCH_THRESHOLD);

    const enc = encryptVoiceprintPayload({
      modelId: MODEL_ID,
      centroid,
      samples: embeddings,
      enrolledAt: nowIso,
    });

    const doc: EncryptedVoiceprintDoc = {
      version: RECORD_VERSION,
      modelId: MODEL_ID,
      threshold,
      sampleCount: embeddings.length,
      enrolledAt: nowIso,
      updatedAt: nowIso,
      ivB64: enc.ivB64,
      authTagB64: enc.authTagB64,
      ciphertextB64: enc.ciphertextB64,
      keyFingerprint: enc.keyFingerprint,
    };

    const storageMode = await saveStoredDoc(doc);

    return {
      ok: true,
      sampleCount: embeddings.length,
      threshold,
      enrolledAt: nowIso,
      storageMode,
      ephemeralKey: enc.ephemeralKey,
      consistencyScore: Math.round(meanPair * 100) / 100,
      sampleQualities,
    };
  } finally {
    // Wipe raw audio memory immediately
    for (const s of decodedSamples) s.fill(0);
  }
}

/**
 * Verifies a transient PCM16 Float32 utterance against the encrypted owner voiceprint.
 * Never persists raw audio. Never returns embeddings or internal scores to browser clients.
 */
export async function verifyOwnerUtterance(
  rawPcm: Float32Array,
  sessionKey: string
): Promise<VerifyResult> {
  const normalized = normalizeAndTrimAudio(rawPcm);
  try {
    const { doc } = await loadStoredDoc();
    if (!doc) {
      return {
        matched: false,
        qualityOk: true,
        livenessOk: true,
        replayDetected: false,
        reason: "not_enrolled",
      };
    }

    const quality = analyzeAudioQuality(normalized, "verify");
    if (!quality.ok) {
      return {
        matched: false,
        qualityOk: false,
        livenessOk: quality.livenessOk,
        replayDetected: false,
        reason: "low_quality",
      };
    }

    if (!quality.livenessOk) {
      return {
        matched: false,
        qualityOk: true,
        livenessOk: false,
        replayDetected: false,
        reason: "liveness_uncertain",
      };
    }

    const replayDetected = checkAndRecordReplayHash(normalized, sessionKey);
    if (replayDetected) {
      return {
        matched: false,
        qualityOk: true,
        livenessOk: true,
        replayDetected: true,
        reason: "replay_detected",
      };
    }

    const dec = decryptVoiceprintDoc(doc);
    if (!dec.payload) {
      return {
        matched: false,
        qualityOk: true,
        livenessOk: true,
        replayDetected: false,
        reason: dec.keyMismatch ? "key_mismatch" : "decrypt_failed",
      };
    }

    const probeEmbedding = await extractSpeakerEmbedding(normalized);
    const centroidSim = cosineSimilarity(probeEmbedding, dec.payload.centroid);
    let maxSampleSim = centroidSim;
    for (const s of dec.payload.samples) {
      const sim = cosineSimilarity(probeEmbedding, s);
      if (sim > maxSampleSim) maxSampleSim = sim;
    }

    // Weighted score leaning heavily on the stable centroid to avoid false positives
    const combinedScore = centroidSim * 0.72 + maxSampleSim * 0.28;
    const threshold = clampThreshold(doc.threshold);
    const matched = centroidSim >= threshold - 0.03 && combinedScore >= threshold;

    return {
      matched,
      qualityOk: true,
      livenessOk: true,
      replayDetected: false,
      reason: matched ? "verified" : "below_threshold",
      internalScore: Math.round(combinedScore * 1000) / 1000,
      internalThreshold: threshold,
    };
  } finally {
    normalized.fill(0);
  }
}

/**
 * Helper to verify a pre-recorded PCM16 buffer for server diagnostics only.
 * Not exposed over any public unauthenticated route.
 */
export function _cosineSimilarityForDiagnostics(a: number[], b: number[]): number {
  return cosineSimilarity(a, b);
}
