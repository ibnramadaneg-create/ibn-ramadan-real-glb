/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Server-side multi-user Windows Desktop Agent Hub.
 *
 * Security design:
 * - OAuth-style Device Pairing Flow: 8-char one-time code (SHA-256 hashed, 5-min TTL).
 * - Per-device Ed25519 public key authentication (challenge-response on every WSS connect).
 * - Zero user passwords stored anywhere. Zero API keys ever sent to Desktop Agents.
 * - Strict uid isolation: every REST route and command dispatch verifies device.ownerUid === caller.uid.
 * - Structured tool allowlist only; blocks PowerShell/CMD/registry/system/browser-credential paths.
 * - Instant Kill Switch (controlPaused) and immediate WebSocket revocation.
 * - Truthful command receipts & audit logging.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { WebSocket } from "ws";
import {
  getApp as getAdminApp,
  getApps as getAdminApps,
  initializeApp as initAdminApp,
} from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  TOOL_BY_NAME,
  isSensitivePathOrCommand,
  sanitizePermissions,
  type DesktopCommandReceipt,
  type DesktopToolName,
  type DeviceAuditEntry,
  type DevicePermissions,
  type PublicDeviceSummary,
} from "./desktop-tools";

const PAIRING_TTL_MS = 5 * 60 * 1000;
const COMMAND_TIMEOUT_TIER1_MS = 20_000;
const COMMAND_TIMEOUT_TIER2_MS = 65_000;
const MAX_DEVICES_PER_USER = 10;
const MAX_AUDIT_PER_USER = 100;
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I ambiguity
const PRIVATE_CONFIG_COLLECTION = "private_server_config";

export interface StoredDeviceRecord {
  deviceId: string;
  ownerUid: string;
  deviceName: string;
  osVersion: string;
  agentVersion: string;
  publicKeyPem: string;
  permissions: DevicePermissions;
  allowedFolders: string[];
  controlPaused: boolean;
  pairedAt: string;
  lastSeenAt: string;
}

interface PairingRecord {
  pairingId: string;
  codeHash: string;
  claimSecretHash: string;
  deviceName: string;
  osVersion: string;
  agentVersion: string;
  publicKeyPem: string;
  status: "pending" | "approved" | "claimed";
  approvedOwnerUid?: string;
  approvedDeviceId?: string;
  createdAtMs: number;
  expiresAtMs: number;
}

interface LiveAgentConnection {
  ws: WebSocket;
  deviceId: string;
  ownerUid: string;
  connectedAt: string;
  lastHeartbeatMs: number;
}

interface PendingCommand {
  commandId: string;
  deviceId: string;
  ownerUid: string;
  tool: DesktopToolName;
  resolve: (receipt: DesktopCommandReceipt) => void;
  timer: NodeJS.Timeout;
}

// ---------------------------------------------------------------------------
// Firebase Admin Firestore Setup (with honest memory fallback in dev preview)
// ---------------------------------------------------------------------------

let cfgProjectId = "";
let cfgDbId = "";
try {
  const p = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(p)) {
    const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
    if (typeof cfg?.projectId === "string" && cfg.projectId && cfg.projectId !== "remixed-project-id") {
      cfgProjectId = cfg.projectId;
    }
    if (typeof cfg?.firestoreDatabaseId === "string" && cfg.firestoreDatabaseId.trim()) {
      cfgDbId = cfg.firestoreDatabaseId.trim();
    }
  }
} catch {}

function getAdminDb() {
  if (!cfgProjectId) return null;
  const app = getAdminApps().length ? getAdminApp() : initAdminApp({ projectId: cfgProjectId });
  return cfgDbId ? getFirestore(app, cfgDbId) : getFirestore(app);
}

let firestoreWritable = true;
let lastStorageMode: "firestore" | "memory" = "memory";

// Memory stores (used when preview sandbox lacks Firestore Admin IAM)
const memPairingsByCodeHash = new Map<string, PairingRecord>();
const memPairingsById = new Map<string, PairingRecord>();
const memDevices = new Map<string, StoredDeviceRecord>(); // deviceId -> record
const memAuditByUser = new Map<string, DeviceAuditEntry[]>();

// Live WSS state (always per-process memory)
const onlineAgents = new Map<string, LiveAgentConnection>();
const pendingCommands = new Map<string, PendingCommand>();

// ---------------------------------------------------------------------------
// Crypto & Validation Helpers
// ---------------------------------------------------------------------------

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function constantTimeHexEqual(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, "hex");
    const bufB = Buffer.from(b, "hex");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function generatePairingCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

export function normalizePairingCode(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.toUpperCase().replace(/[^A-Z2-9]/g, "");
}

function sanitizeText(val: unknown, maxLen: number, fallback: string): string {
  if (typeof val !== "string") return fallback;
  const cleaned = val.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function sanitizeAllowedFolders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 260);
    if (!trimmed) continue;
    if (isSensitivePathOrCommand(trimmed)) continue;
    out.push(trimmed);
    if (out.length >= 12) break;
  }
  return out;
}

function validateEd25519PublicKey(pem: unknown): string | null {
  if (typeof pem !== "string" || pem.trim().length < 40 || pem.length > 2048) return null;
  try {
    const keyObj = crypto.createPublicKey(pem.trim());
    if (keyObj.asymmetricKeyType !== "ed25519") return null;
    return keyObj.export({ type: "spki", format: "pem" }).toString();
  } catch {
    return null;
  }
}

function scanArgsForBlockedContent(args: unknown): boolean {
  if (typeof args === "string") return isSensitivePathOrCommand(args);
  if (Array.isArray(args)) return args.some(scanArgsForBlockedContent);
  if (args && typeof args === "object") {
    return Object.values(args).some(scanArgsForBlockedContent);
  }
  return false;
}

function toPublicSummary(dev: StoredDeviceRecord): PublicDeviceSummary {
  const live = onlineAgents.get(dev.deviceId);
  return {
    deviceId: dev.deviceId,
    deviceName: dev.deviceName,
    osVersion: dev.osVersion,
    agentVersion: dev.agentVersion,
    permissions: sanitizePermissions(dev.permissions),
    allowedFolders: dev.allowedFolders || [],
    online: Boolean(live && live.ownerUid === dev.ownerUid && live.ws.readyState === 1),
    controlPaused: Boolean(dev.controlPaused),
    pairedAt: dev.pairedAt,
    lastSeenAt: live ? new Date(live.lastHeartbeatMs).toISOString() : dev.lastSeenAt,
  };
}

function pruneExpiredPairings(): void {
  const now = Date.now();
  for (const [id, rec] of memPairingsById.entries()) {
    if (rec.expiresAtMs < now || rec.status === "claimed") {
      memPairingsById.delete(id);
      memPairingsByCodeHash.delete(rec.codeHash);
    }
  }
}

// ---------------------------------------------------------------------------
// Storage Accessors (Firestore primary, memory fallback)
// ---------------------------------------------------------------------------

async function savePairingRecord(rec: PairingRecord): Promise<void> {
  pruneExpiredPairings();
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        await db.collection(PRIVATE_CONFIG_COLLECTION).doc(`pairing_${rec.codeHash}`).set(rec);
        lastStorageMode = "firestore";
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
  memPairingsByCodeHash.set(rec.codeHash, rec);
  memPairingsById.set(rec.pairingId, rec);
}

async function getPairingByCodeHash(codeHash: string): Promise<PairingRecord | null> {
  pruneExpiredPairings();
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        const snap = await db.collection(PRIVATE_CONFIG_COLLECTION).doc(`pairing_${codeHash}`).get();
        if (snap.exists) {
          lastStorageMode = "firestore";
          return snap.data() as PairingRecord;
        }
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
  return memPairingsByCodeHash.get(codeHash) || null;
}

async function deletePairingRecord(rec: PairingRecord): Promise<void> {
  memPairingsByCodeHash.delete(rec.codeHash);
  memPairingsById.delete(rec.pairingId);
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        await db.collection(PRIVATE_CONFIG_COLLECTION).doc(`pairing_${rec.codeHash}`).delete();
      }
    } catch {}
  }
}

async function saveDeviceRecord(dev: StoredDeviceRecord): Promise<"firestore" | "memory"> {
  memDevices.set(dev.deviceId, dev);
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        await Promise.all([
          db.collection("users").doc(dev.ownerUid).collection("devices").doc(dev.deviceId).set(dev),
          db.collection(PRIVATE_CONFIG_COLLECTION).doc(`device_dir_${dev.deviceId}`).set({
            ownerUid: dev.ownerUid,
            deviceId: dev.deviceId,
          }),
        ]);
        lastStorageMode = "firestore";
        return "firestore";
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
  return "memory";
}

export async function getDeviceRecordById(deviceId: string): Promise<StoredDeviceRecord | null> {
  const mem = memDevices.get(deviceId);
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        const dirSnap = await db.collection(PRIVATE_CONFIG_COLLECTION).doc(`device_dir_${deviceId}`).get();
        if (dirSnap.exists) {
          const ownerUid = String(dirSnap.data()?.ownerUid || "");
          if (ownerUid) {
            const devSnap = await db.collection("users").doc(ownerUid).collection("devices").doc(deviceId).get();
            if (devSnap.exists) {
              const rec = devSnap.data() as StoredDeviceRecord;
              memDevices.set(deviceId, rec);
              lastStorageMode = "firestore";
              return rec;
            }
          }
        }
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
  return mem || null;
}

async function listDevicesForOwner(ownerUid: string): Promise<{ devices: StoredDeviceRecord[]; storageMode: "firestore" | "memory" }> {
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        const snap = await db.collection("users").doc(ownerUid).collection("devices").get();
        const docs = snap.docs.map(d => d.data() as StoredDeviceRecord);
        for (const d of docs) memDevices.set(d.deviceId, d);
        lastStorageMode = "firestore";
        return { devices: docs, storageMode: "firestore" };
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
  const filtered = Array.from(memDevices.values()).filter(d => d.ownerUid === ownerUid);
  return { devices: filtered, storageMode: lastStorageMode };
}

async function deleteDeviceRecord(ownerUid: string, deviceId: string): Promise<void> {
  memDevices.delete(deviceId);
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        await Promise.all([
          db.collection("users").doc(ownerUid).collection("devices").doc(deviceId).delete(),
          db.collection(PRIVATE_CONFIG_COLLECTION).doc(`device_dir_${deviceId}`).delete(),
        ]);
      }
    } catch {}
  }
}

async function appendAuditEntry(ownerUid: string, entry: Omit<DeviceAuditEntry, "id">): Promise<void> {
  const full: DeviceAuditEntry = {
    id: `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`,
    ...entry,
  };
  const existing = memAuditByUser.get(ownerUid) || [];
  existing.unshift(full);
  if (existing.length > MAX_AUDIT_PER_USER) existing.length = MAX_AUDIT_PER_USER;
  memAuditByUser.set(ownerUid, existing);

  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        await db.collection("users").doc(ownerUid).collection("auditLogs").doc(full.id).set(full);
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
}

export async function listAuditLogsForOwner(ownerUid: string, deviceId?: string): Promise<DeviceAuditEntry[]> {
  if (firestoreWritable) {
    try {
      const db = getAdminDb();
      if (db) {
        const snap = await db
          .collection("users")
          .doc(ownerUid)
          .collection("auditLogs")
          .orderBy("createdAt", "desc")
          .limit(50)
          .get();
        const docs = snap.docs.map(d => d.data() as DeviceAuditEntry);
        return deviceId ? docs.filter(d => d.deviceId === deviceId) : docs;
      }
    } catch {
      firestoreWritable = false;
      lastStorageMode = "memory";
    }
  }
  const list = memAuditByUser.get(ownerUid) || [];
  return deviceId ? list.filter(e => e.deviceId === deviceId).slice(0, 50) : list.slice(0, 50);
}

// ---------------------------------------------------------------------------
// Public Pairing & Device Management API
// ---------------------------------------------------------------------------

export function getDeviceHubStorageMode(): "firestore" | "memory" {
  return lastStorageMode;
}

export async function initDevicePairing(params: {
  deviceName: unknown;
  osVersion: unknown;
  agentVersion: unknown;
  publicKeyPem: unknown;
}): Promise<{
  ok: boolean;
  error?: string;
  pairingId?: string;
  pairingCode?: string;
  claimSecret?: string;
  expiresInSec?: number;
}> {
  const validPem = validateEd25519PublicKey(params.publicKeyPem);
  if (!validPem) {
    return { ok: false, error: "INVALID_PUBLIC_KEY: يجب إرسال مفتاح عام Ed25519 صالح." };
  }

  const pairingCode = generatePairingCode();
  const normalizedCode = normalizePairingCode(pairingCode);
  const codeHash = sha256Hex(normalizedCode);
  const claimSecret = crypto.randomBytes(24).toString("base64url");
  const claimSecretHash = sha256Hex(claimSecret);
  const pairingId = `pair_${crypto.randomBytes(12).toString("hex")}`;
  const now = Date.now();

  const rec: PairingRecord = {
    pairingId,
    codeHash,
    claimSecretHash,
    deviceName: sanitizeText(params.deviceName, 60, "Windows PC"),
    osVersion: sanitizeText(params.osVersion, 40, "Windows 10/11"),
    agentVersion: sanitizeText(params.agentVersion, 24, "1.0.0"),
    publicKeyPem: validPem,
    status: "pending",
    createdAtMs: now,
    expiresAtMs: now + PAIRING_TTL_MS,
  };
  await savePairingRecord(rec);

  return {
    ok: true,
    pairingId,
    pairingCode,
    claimSecret,
    expiresInSec: Math.floor(PAIRING_TTL_MS / 1000),
  };
}

export async function approveDevicePairing(params: {
  ownerUid: string;
  pairingCode: unknown;
  customDeviceName?: unknown;
  permissions?: unknown;
  allowedFolders?: unknown;
}): Promise<{
  ok: boolean;
  statusCode?: number;
  error?: string;
  device?: PublicDeviceSummary;
  storageMode?: "firestore" | "memory";
}> {
  const normalized = normalizePairingCode(params.pairingCode);
  if (normalized.length !== 8) {
    return { ok: false, statusCode: 400, error: "رمز الربط يجب أن يتكون من 8 خانات." };
  }
  const codeHash = sha256Hex(normalized);
  const rec = await getPairingByCodeHash(codeHash);
  if (!rec || rec.expiresAtMs < Date.now() || rec.status !== "pending") {
    return { ok: false, statusCode: 404, error: "رمز الربط غير صحيح أو منتهي الصلاحية." };
  }

  const existingList = await listDevicesForOwner(params.ownerUid);
  if (existingList.devices.length >= MAX_DEVICES_PER_USER) {
    return {
      ok: false,
      statusCode: 400,
      error: `وصلت إلى الحد الأقصى للأجهزة المرتبطة (${MAX_DEVICES_PER_USER} أجهزة).`,
    };
  }

  const nowIso = new Date().toISOString();
  const deviceId = `dev_${crypto.randomBytes(12).toString("hex")}`;
  const dev: StoredDeviceRecord = {
    deviceId,
    ownerUid: params.ownerUid,
    deviceName: sanitizeText(params.customDeviceName || rec.deviceName, 60, rec.deviceName),
    osVersion: rec.osVersion,
    agentVersion: rec.agentVersion,
    publicKeyPem: rec.publicKeyPem,
    permissions: sanitizePermissions(params.permissions),
    allowedFolders: sanitizeAllowedFolders(params.allowedFolders),
    controlPaused: false,
    pairedAt: nowIso,
    lastSeenAt: nowIso,
  };

  const storageMode = await saveDeviceRecord(dev);
  rec.status = "approved";
  rec.approvedOwnerUid = params.ownerUid;
  rec.approvedDeviceId = deviceId;
  await savePairingRecord(rec);

  await appendAuditEntry(params.ownerUid, {
    deviceId,
    deviceName: dev.deviceName,
    tool: "device.pair",
    status: "ok",
    summary: `تم ربط الجهاز بموافقة صريحة (${dev.osVersion}).`,
    createdAt: nowIso,
  });

  return {
    ok: true,
    device: toPublicSummary(dev),
    storageMode,
  };
}

export async function pollDevicePairing(params: {
  pairingId: unknown;
  claimSecret: unknown;
}): Promise<{
  status: "pending" | "approved" | "expired" | "invalid";
  deviceId?: string;
  deviceName?: string;
  permissions?: DevicePermissions;
}> {
  const pairingId = typeof params.pairingId === "string" ? params.pairingId.trim() : "";
  const claimSecret = typeof params.claimSecret === "string" ? params.claimSecret.trim() : "";
  if (!pairingId || !claimSecret) return { status: "invalid" };

  pruneExpiredPairings();
  const rec = memPairingsById.get(pairingId);
  if (!rec) return { status: "expired" };
  if (rec.expiresAtMs < Date.now()) {
    await deletePairingRecord(rec);
    return { status: "expired" };
  }
  const secretHash = sha256Hex(claimSecret);
  if (!constantTimeHexEqual(secretHash, rec.claimSecretHash)) {
    return { status: "invalid" };
  }
  if (rec.status === "pending") return { status: "pending" };
  if (rec.status === "approved" && rec.approvedDeviceId) {
    const dev = await getDeviceRecordById(rec.approvedDeviceId);
    rec.status = "claimed";
    await deletePairingRecord(rec);
    return {
      status: "approved",
      deviceId: dev?.deviceId || rec.approvedDeviceId,
      deviceName: dev?.deviceName || rec.deviceName,
      permissions: dev?.permissions,
    };
  }
  return { status: "expired" };
}

export async function getOwnerDevices(ownerUid: string): Promise<{
  devices: PublicDeviceSummary[];
  storageMode: "firestore" | "memory";
}> {
  const { devices, storageMode } = await listDevicesForOwner(ownerUid);
  return {
    devices: devices.map(toPublicSummary).sort((a, b) => b.pairedAt.localeCompare(a.pairedAt)),
    storageMode,
  };
}

export async function updateOwnerDeviceSettings(params: {
  ownerUid: string;
  deviceId: string;
  permissions?: unknown;
  allowedFolders?: unknown;
  controlPaused?: unknown;
  deviceName?: unknown;
}): Promise<{ ok: boolean; statusCode?: number; error?: string; device?: PublicDeviceSummary }> {
  const dev = await getDeviceRecordById(params.deviceId);
  if (!dev || dev.ownerUid !== params.ownerUid) {
    return { ok: false, statusCode: 404, error: "الجهاز غير موجود أو غير مرتبط بحسابك." };
  }

  if (params.permissions !== undefined) {
    dev.permissions = sanitizePermissions(params.permissions);
  }
  if (params.allowedFolders !== undefined) {
    dev.allowedFolders = sanitizeAllowedFolders(params.allowedFolders);
  }
  if (typeof params.controlPaused === "boolean") {
    dev.controlPaused = params.controlPaused;
    if (dev.controlPaused) {
      cancelPendingCommandsForDevice(dev.deviceId, "stopped", "تم إيقاف التحكم الفوري من قبل المستخدم.");
    }
  }
  if (params.deviceName !== undefined) {
    dev.deviceName = sanitizeText(params.deviceName, 60, dev.deviceName);
  }
  await saveDeviceRecord(dev);

  const live = onlineAgents.get(dev.deviceId);
  if (live && live.ws.readyState === 1) {
    try {
      live.ws.send(
        JSON.stringify({
          type: "policy_update",
          permissions: dev.permissions,
          allowedFolders: dev.allowedFolders,
          controlPaused: dev.controlPaused,
        })
      );
    } catch {}
  }

  await appendAuditEntry(params.ownerUid, {
    deviceId: dev.deviceId,
    deviceName: dev.deviceName,
    tool: dev.controlPaused ? "control.stop" : "device.policy",
    status: dev.controlPaused ? "stopped" : "ok",
    summary: dev.controlPaused ? "تم إيقاف التحكم الفوري في الجهاز." : "تم تحديث صلاحيات الجهاز.",
    createdAt: new Date().toISOString(),
  });

  return { ok: true, device: toPublicSummary(dev) };
}

export async function revokeOwnerDevice(ownerUid: string, deviceId: string): Promise<{
  ok: boolean;
  statusCode?: number;
  error?: string;
}> {
  const dev = await getDeviceRecordById(deviceId);
  if (!dev || dev.ownerUid !== ownerUid) {
    return { ok: false, statusCode: 404, error: "الجهاز غير موجود أو غير مرتبط بحسابك." };
  }

  cancelPendingCommandsForDevice(deviceId, "cancelled", "تم فصل الجهاز من الحساب.");
  const live = onlineAgents.get(deviceId);
  if (live) {
    onlineAgents.delete(deviceId);
    try {
      live.ws.send(JSON.stringify({ type: "device_revoked" }));
      live.ws.close(1008, "Device revoked by owner");
    } catch {}
  }

  await deleteDeviceRecord(ownerUid, deviceId);
  await appendAuditEntry(ownerUid, {
    deviceId,
    deviceName: dev.deviceName,
    tool: "device.revoke",
    status: "ok",
    summary: "تم فصل الجهاز وإلغاء جميع صلاحياته فوراً.",
    createdAt: new Date().toISOString(),
  });

  return { ok: true };
}

function cancelPendingCommandsForDevice(
  deviceId: string,
  status: DesktopCommandReceipt["status"],
  message: string
): void {
  for (const [cmdId, pending] of pendingCommands.entries()) {
    if (pending.deviceId === deviceId) {
      clearTimeout(pending.timer);
      pendingCommands.delete(cmdId);
      pending.resolve({
        commandId: cmdId,
        tool: pending.tool,
        status,
        message,
        executedAt: new Date().toISOString(),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Authenticated Command Dispatch (Strict Allowlist + Ownership + Receipts)
// ---------------------------------------------------------------------------

export async function dispatchCommandToDevice(params: {
  ownerUid: string;
  deviceId: string;
  tool: unknown;
  args: unknown;
}): Promise<DesktopCommandReceipt> {
  const commandId = `cmd_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  const nowIso = new Date().toISOString();
  const toolSpec = typeof params.tool === "string" ? TOOL_BY_NAME.get(params.tool) : undefined;

  if (!toolSpec) {
    return {
      commandId,
      tool: "app.open",
      status: "denied",
      message: "تم رفض الأمر: الأداة غير مدرجة ضمن القائمة المسموح بها (يُمنع تنفيذ أوامر النظام العشوائية).",
      executedAt: nowIso,
    };
  }

  if (scanArgsForBlockedContent(params.args)) {
    await appendAuditEntry(params.ownerUid, {
      deviceId: params.deviceId,
      deviceName: "—",
      tool: toolSpec.name,
      status: "denied",
      summary: "تم حظر الأمر لاحتوائه على مسار أو أمر نظام حساس محظور.",
      createdAt: nowIso,
    });
    return {
      commandId,
      tool: toolSpec.name,
      status: "denied",
      message: "تم حظر الأمر أمنياً: غير مسموح بتنفيذ أوامر Shell أو الوصول إلى ملفات النظام والمتصفح الحساسة.",
      executedAt: nowIso,
    };
  }

  const dev = await getDeviceRecordById(params.deviceId);
  if (!dev || dev.ownerUid !== params.ownerUid) {
    return {
      commandId,
      tool: toolSpec.name,
      status: "denied",
      message: "لا يمكن الوصول إلى هذا الجهاز (غير موجود أو غير مرتبط بحسابك).",
      executedAt: nowIso,
    };
  }

  if (dev.controlPaused) {
    await appendAuditEntry(params.ownerUid, {
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      tool: toolSpec.name,
      status: "stopped",
      summary: "تم منع التنفيذ لأن وضع إيقاف التحكم مفعّل على الجهاز.",
      createdAt: nowIso,
    });
    return {
      commandId,
      tool: toolSpec.name,
      status: "stopped",
      message: "التحكم في هذا الجهاز موقوف حالياً. فعّله من إعدادات الجهاز أولاً.",
      executedAt: nowIso,
    };
  }

  if (!dev.permissions[toolSpec.permission]) {
    await appendAuditEntry(params.ownerUid, {
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      tool: toolSpec.name,
      status: "denied",
      summary: `صلاحية "${toolSpec.permission}" مغلقة على الجهاز.`,
      createdAt: nowIso,
    });
    return {
      commandId,
      tool: toolSpec.name,
      status: "denied",
      message: `صلاحية تنفيذ "${toolSpec.descriptionAr}" غير مفعّلة على جهاز "${dev.deviceName}".`,
      executedAt: nowIso,
    };
  }

  const live = onlineAgents.get(dev.deviceId);
  if (!live || live.ownerUid !== params.ownerUid || live.ws.readyState !== 1) {
    await appendAuditEntry(params.ownerUid, {
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      tool: toolSpec.name,
      status: "offline",
      summary: "الجهاز غير متصل بالخادم حالياً.",
      createdAt: nowIso,
    });
    return {
      commandId,
      tool: toolSpec.name,
      status: "offline",
      message: `جهاز "${dev.deviceName}" غير متصل حالياً. تأكد من تشغيل برنامج IBN RAMADAN Desktop Agent عليه.`,
      executedAt: nowIso,
    };
  }

  const timeoutMs = toolSpec.riskTier === 2 ? COMMAND_TIMEOUT_TIER2_MS : COMMAND_TIMEOUT_TIER1_MS;

  return new Promise<DesktopCommandReceipt>(resolve => {
    const timer = setTimeout(() => {
      pendingCommands.delete(commandId);
      const receipt: DesktopCommandReceipt = {
        commandId,
        tool: toolSpec.name,
        status: "timeout",
        message: `انتهت مهلة انتظار الرد من جهاز "${dev.deviceName}".`,
        executedAt: new Date().toISOString(),
      };
      void appendAuditEntry(params.ownerUid, {
        deviceId: dev.deviceId,
        deviceName: dev.deviceName,
        tool: toolSpec.name,
        status: "timeout",
        summary: receipt.message,
        createdAt: receipt.executedAt,
      });
      resolve(receipt);
    }, timeoutMs);

    pendingCommands.set(commandId, {
      commandId,
      deviceId: dev.deviceId,
      ownerUid: params.ownerUid,
      tool: toolSpec.name,
      resolve,
      timer,
    });

    try {
      live.ws.send(
        JSON.stringify({
          type: "command",
          commandId,
          tool: toolSpec.name,
          riskTier: toolSpec.riskTier,
          requiresConfirmation: toolSpec.riskTier === 2,
          args: params.args && typeof params.args === "object" ? params.args : {},
        })
      );
    } catch {
      clearTimeout(timer);
      pendingCommands.delete(commandId);
      resolve({
        commandId,
        tool: toolSpec.name,
        status: "error",
        message: "تعذر إرسال الأمر عبر الاتصال المشفر إلى الجهاز.",
        executedAt: new Date().toISOString(),
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Outbound-only Windows Agent WebSocket Handler (/api/agent-ws)
// ---------------------------------------------------------------------------

export function attachAgentWebSocketHandlers(ws: WebSocket): void {
  let authedDeviceId: string | null = null;
  let authedOwnerUid: string | null = null;
  let pendingNonce: string | null = null;
  let pendingDevice: StoredDeviceRecord | null = null;

  const authTimer = setTimeout(() => {
    if (!authedDeviceId) {
      try {
        ws.close(1008, "Authentication timeout");
      } catch {}
    }
  }, 15_000);

  ws.on("message", async raw => {
    try {
      const msg = JSON.parse(raw.toString());

      if (!authedDeviceId) {
        if (msg.type === "agent_hello") {
          const deviceId = typeof msg.deviceId === "string" ? msg.deviceId.trim() : "";
          const dev = deviceId ? await getDeviceRecordById(deviceId) : null;
          if (!dev) {
            ws.send(JSON.stringify({ type: "auth_error", error: "UNKNOWN_DEVICE" }));
            ws.close(1008, "Unknown device");
            return;
          }
          pendingDevice = dev;
          pendingNonce = crypto.randomBytes(32).toString("base64");
          ws.send(JSON.stringify({ type: "challenge", nonce: pendingNonce }));
          return;
        }

        if (msg.type === "challenge_response" && pendingDevice && pendingNonce) {
          const sigB64 = typeof msg.signatureB64 === "string" ? msg.signatureB64.trim() : "";
          let valid = false;
          try {
            const pubKey = crypto.createPublicKey(pendingDevice.publicKeyPem);
            valid = crypto.verify(
              null,
              Buffer.from(pendingNonce, "base64"),
              pubKey,
              Buffer.from(sigB64, "base64")
            );
          } catch {
            valid = false;
          }
          if (!valid) {
            ws.send(JSON.stringify({ type: "auth_error", error: "INVALID_SIGNATURE" }));
            ws.close(1008, "Invalid signature");
            return;
          }

          clearTimeout(authTimer);
          authedDeviceId = pendingDevice.deviceId;
          authedOwnerUid = pendingDevice.ownerUid;
          pendingNonce = null;

          // Disconnect any stale previous socket for the same deviceId
          const prev = onlineAgents.get(authedDeviceId);
          if (prev && prev.ws !== ws) {
            try {
              prev.ws.close(1000, "Replaced by newer connection");
            } catch {}
          }

          const nowMs = Date.now();
          onlineAgents.set(authedDeviceId, {
            ws,
            deviceId: authedDeviceId,
            ownerUid: authedOwnerUid,
            connectedAt: new Date(nowMs).toISOString(),
            lastHeartbeatMs: nowMs,
          });
          pendingDevice.lastSeenAt = new Date(nowMs).toISOString();
          await saveDeviceRecord(pendingDevice);

          ws.send(
            JSON.stringify({
              type: "agent_authenticated",
              deviceId: pendingDevice.deviceId,
              deviceName: pendingDevice.deviceName,
              permissions: pendingDevice.permissions,
              allowedFolders: pendingDevice.allowedFolders,
              controlPaused: pendingDevice.controlPaused,
            })
          );
          return;
        }
        return;
      }

      // Authenticated Agent Messages
      const conn = onlineAgents.get(authedDeviceId);
      if (conn) conn.lastHeartbeatMs = Date.now();

      if (msg.type === "heartbeat") {
        ws.send(JSON.stringify({ type: "heartbeat_ack", ts: Date.now() }));
        return;
      }

      if (msg.type === "local_kill_switch") {
        const paused = msg.controlPaused === true;
        await updateOwnerDeviceSettings({
          ownerUid: authedOwnerUid!,
          deviceId: authedDeviceId,
          controlPaused: paused,
        });
        return;
      }

      if (msg.type === "command_result" && typeof msg.commandId === "string") {
        const pending = pendingCommands.get(msg.commandId);
        if (!pending || pending.deviceId !== authedDeviceId) return;
        clearTimeout(pending.timer);
        pendingCommands.delete(msg.commandId);

        const allowedStatuses = new Set([
          "ok",
          "denied",
          "confirmation_required",
          "cancelled",
          "error",
          "stopped",
        ]);
        const safeStatus = allowedStatuses.has(msg.status)
          ? (msg.status as DesktopCommandReceipt["status"])
          : "error";

        const receipt: DesktopCommandReceipt = {
          commandId: pending.commandId,
          tool: pending.tool,
          status: safeStatus,
          message: sanitizeText(msg.message, 600, "تم استلام النتيجة من الجهاز."),
          data: msg.data && typeof msg.data === "object" ? msg.data : undefined,
          executedAt: new Date().toISOString(),
        };

        const dev = await getDeviceRecordById(authedDeviceId);
        await appendAuditEntry(pending.ownerUid, {
          deviceId: authedDeviceId,
          deviceName: dev?.deviceName || "Windows PC",
          tool: pending.tool,
          status: safeStatus,
          summary: receipt.message,
          createdAt: receipt.executedAt,
        });

        pending.resolve(receipt);
      }
    } catch {
      try {
        ws.close(1003, "Malformed payload");
      } catch {}
    }
  });

  ws.on("close", () => {
    clearTimeout(authTimer);
    if (authedDeviceId) {
      const cur = onlineAgents.get(authedDeviceId);
      if (cur && cur.ws === ws) {
        onlineAgents.delete(authedDeviceId);
      }
      cancelPendingCommandsForDevice(
        authedDeviceId,
        "offline",
        "انقطع الاتصال بالجهاز أثناء انتظار تنفيذ الأمر."
      );
    }
  });
}
