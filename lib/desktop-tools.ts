/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Shared Desktop Agent tool registry, permission model, and risk-tier policy.
 *
 * Security invariants:
 * - Zero arbitrary shell / PowerShell / cmd execution.
 * - Every tool belongs to an explicit permission category and risk tier.
 * - Tier 1: Auto-executes when that permission is enabled on the paired device.
 * - Tier 2: Requires explicit user confirmation on the Windows device before executing.
 * - Tier 3 (BLOCKED): Rejected permanently on both server and Desktop Agent.
 */
import { Type } from "../genaiProxy";

export type DevicePermissionKey =
  | "apps"
  | "web"
  | "filesRead"
  | "filesWrite"
  | "filesDelete"
  | "office"
  | "screenCapture"
  | "mouseKeyboard"
  | "comms";

export type DevicePermissions = Record<DevicePermissionKey, boolean>;

export const DEFAULT_DEVICE_PERMISSIONS: DevicePermissions = {
  apps: true,
  web: true,
  filesRead: true,
  filesWrite: true,
  filesDelete: false,
  office: true,
  screenCapture: false,
  mouseKeyboard: false,
  comms: false,
};

export const PERMISSION_LABELS_AR: Record<DevicePermissionKey, { title: string; desc: string; sensitive?: boolean }> = {
  apps: { title: "فتح وإغلاق البرامج", desc: "تشغيل البرامج المسموح بها وإغلاقها (الإغلاق يطلب تأكيداً)" },
  web: { title: "المواقع والبحث", desc: "فتح روابط https والبحث في المتصفح الافتراضي" },
  filesRead: { title: "البحث وقراءة الملفات", desc: "البحث والقراءة داخل المجلدات المصرّح بها فقط" },
  filesWrite: { title: "إنشاء الملفات والمجلدات", desc: "إنشاء مجلدات وملفات جديدة داخل مساحة العمل" },
  filesDelete: { title: "حذف ونقل الملفات", desc: "يتطلب دائماً تأكيداً صريحاً على الجهاز قبل التنفيذ", sensitive: true },
  office: { title: "ملفات Word وExcel", desc: "إنشاء وتعديل ملفات .docx و.xlsx محلياً" },
  screenCapture: { title: "التقاط صورة للشاشة", desc: "إرسال لقطة شاشة فقط عند طلبك المباشر", sensitive: true },
  mouseKeyboard: { title: "الماوس ولوحة المفاتيح", desc: "إجراءات نقر وكتابة بموافقة وتأكيد مسبق لكل مهمة", sensitive: true },
  comms: { title: "إرسال الرسائل والبريد", desc: "يتطلب دائماً تأكيداً صريحاً قبل الإرسال", sensitive: true },
};

export type DesktopToolName =
  | "app.open"
  | "app.close"
  | "web.open"
  | "web.search"
  | "fs.search"
  | "fs.read"
  | "fs.create"
  | "fs.move"
  | "fs.delete"
  | "office.word_write"
  | "office.excel_write"
  | "screen.capture"
  | "input.mouse"
  | "input.keyboard"
  | "comms.send";

export type RiskTier = 1 | 2;

export interface DesktopToolSpec {
  name: DesktopToolName;
  geminiFnName: string;
  permission: DevicePermissionKey;
  riskTier: RiskTier;
  descriptionAr: string;
  descriptionEn: string;
  parameters: Record<string, any>;
  required: string[];
}

export const DESKTOP_TOOL_SPECS: DesktopToolSpec[] = [
  {
    name: "app.open",
    geminiFnName: "windows_open_app",
    permission: "apps",
    riskTier: 1,
    descriptionAr: "فتح برنامج مثبت على جهاز Windows",
    descriptionEn: "Open an installed Windows application by safe name or allowlisted alias (e.g., notepad, calculator, chrome, edge, word, excel, explorer).",
    parameters: {
      appName: { type: Type.STRING, description: "Application name or safe alias" },
    },
    required: ["appName"],
  },
  {
    name: "app.close",
    geminiFnName: "windows_close_app",
    permission: "apps",
    riskTier: 2,
    descriptionAr: "إغلاق برنامج يعمل حالياً (يطلب تأكيد المستخدم على الجهاز)",
    descriptionEn: "Close a running Windows application. Always asks for user confirmation on the device first so unsaved work is protected.",
    parameters: {
      appName: { type: Type.STRING, description: "Running application name" },
    },
    required: ["appName"],
  },
  {
    name: "web.open",
    geminiFnName: "windows_open_website",
    permission: "web",
    riskTier: 1,
    descriptionAr: "فتح موقع إلكتروني آمن (https) في المتصفح",
    descriptionEn: "Open a safe https:// website URL in the user's default browser.",
    parameters: {
      url: { type: Type.STRING, description: "Full https:// URL" },
    },
    required: ["url"],
  },
  {
    name: "web.search",
    geminiFnName: "windows_web_search",
    permission: "web",
    riskTier: 1,
    descriptionAr: "البحث على الإنترنت عبر المتصفح",
    descriptionEn: "Search the web in the user's default browser using a query string.",
    parameters: {
      query: { type: Type.STRING, description: "Search query text" },
    },
    required: ["query"],
  },
  {
    name: "fs.search",
    geminiFnName: "windows_search_files",
    permission: "filesRead",
    riskTier: 1,
    descriptionAr: "البحث عن ملفات داخل المجلدات المصرّح بها",
    descriptionEn: "Search for files by name inside the user's allowed folders on Windows.",
    parameters: {
      query: { type: Type.STRING, description: "Filename fragment or extension" },
      folder: { type: Type.STRING, description: "Optional allowed subfolder path" },
    },
    required: ["query"],
  },
  {
    name: "fs.read",
    geminiFnName: "windows_read_file",
    permission: "filesRead",
    riskTier: 1,
    descriptionAr: "قراءة محتوى ملف نصي داخل المجلدات المصرّح بها",
    descriptionEn: "Read text content of a file inside the user's allowed folders.",
    parameters: {
      path: { type: Type.STRING, description: "Path inside allowed folder" },
    },
    required: ["path"],
  },
  {
    name: "fs.create",
    geminiFnName: "windows_create_file_or_folder",
    permission: "filesWrite",
    riskTier: 1,
    descriptionAr: "إنشاء ملف أو مجلد جديد داخل مساحة العمل المصرّح بها",
    descriptionEn: "Create a new folder or text file inside the user's allowed workspace folder.",
    parameters: {
      kind: { type: Type.STRING, description: "'file' or 'folder'" },
      path: { type: Type.STRING, description: "Target relative or allowed path" },
      content: { type: Type.STRING, description: "Initial text content when kind is 'file'" },
    },
    required: ["kind", "path"],
  },
  {
    name: "fs.move",
    geminiFnName: "windows_move_or_rename_file",
    permission: "filesDelete",
    riskTier: 2,
    descriptionAr: "نقل أو إعادة تسمية ملف (يطلب تأكيداً صريحاً)",
    descriptionEn: "Move or rename a file inside allowed folders. Requires explicit user confirmation on device.",
    parameters: {
      sourcePath: { type: Type.STRING, description: "Source path inside allowed folders" },
      targetPath: { type: Type.STRING, description: "Destination path inside allowed folders" },
    },
    required: ["sourcePath", "targetPath"],
  },
  {
    name: "fs.delete",
    geminiFnName: "windows_delete_file",
    permission: "filesDelete",
    riskTier: 2,
    descriptionAr: "حذف ملف أو مجلد (يطلب تأكيداً صريحاً على الجهاز)",
    descriptionEn: "Move a file or folder to the Recycle Bin. Always requires explicit user confirmation on device.",
    parameters: {
      path: { type: Type.STRING, description: "Path inside allowed folders" },
    },
    required: ["path"],
  },
  {
    name: "office.word_write",
    geminiFnName: "windows_write_word_doc",
    permission: "office",
    riskTier: 1,
    descriptionAr: "إنشاء أو تحديث ملف Word (.docx)",
    descriptionEn: "Create or append content to a Word (.docx) document inside the allowed workspace folder.",
    parameters: {
      path: { type: Type.STRING, description: "Output .docx path inside allowed folders" },
      title: { type: Type.STRING, description: "Optional document heading" },
      paragraphs: { type: Type.STRING, description: "Plain text paragraphs separated by newlines" },
    },
    required: ["path", "paragraphs"],
  },
  {
    name: "office.excel_write",
    geminiFnName: "windows_write_excel_file",
    permission: "office",
    riskTier: 1,
    descriptionAr: "إنشاء أو تحديث جدول Excel (.xlsx)",
    descriptionEn: "Create or write structured tabular data to an Excel (.xlsx) workbook inside the allowed workspace folder.",
    parameters: {
      path: { type: Type.STRING, description: "Output .xlsx path inside allowed folders" },
      sheetName: { type: Type.STRING, description: "Optional worksheet name" },
      rowsJson: { type: Type.STRING, description: "JSON array of row arrays, e.g. [[\"الاسم\",\"القيمة\"],[\"أحمد\",100]]" },
    },
    required: ["path", "rowsJson"],
  },
  {
    name: "screen.capture",
    geminiFnName: "windows_capture_screenshot",
    permission: "screenCapture",
    riskTier: 1,
    descriptionAr: "التقاط صورة للشاشة الحالية (عند تفعيل الصلاحية)",
    descriptionEn: "Capture a screenshot of the user's primary display if screenCapture permission is enabled.",
    parameters: {
      reason: { type: Type.STRING, description: "Short reason shown in the user's device audit log" },
    },
    required: ["reason"],
  },
  {
    name: "input.mouse",
    geminiFnName: "windows_mouse_action",
    permission: "mouseKeyboard",
    riskTier: 2,
    descriptionAr: "تنفيذ نقرة أو تحريك ماوس (يطلب تأكيداً)",
    descriptionEn: "Move cursor or click on the Windows desktop. Requires explicit confirmation on the device.",
    parameters: {
      action: { type: Type.STRING, description: "'move', 'click', 'double_click', or 'right_click'" },
      x: { type: Type.INTEGER, description: "Horizontal pixel coordinate" },
      y: { type: Type.INTEGER, description: "Vertical pixel coordinate" },
    },
    required: ["action", "x", "y"],
  },
  {
    name: "input.keyboard",
    geminiFnName: "windows_keyboard_action",
    permission: "mouseKeyboard",
    riskTier: 2,
    descriptionAr: "كتابة نص أو اختصار لوحة مفاتيح (يطلب تأكيداً)",
    descriptionEn: "Type text or send a safe keyboard shortcut. Requires explicit confirmation on the device.",
    parameters: {
      mode: { type: Type.STRING, description: "'text' or 'hotkey'" },
      value: { type: Type.STRING, description: "Text to type or safe hotkey like 'ctrl+c'" },
    },
    required: ["mode", "value"],
  },
  {
    name: "comms.send",
    geminiFnName: "windows_send_message",
    permission: "comms",
    riskTier: 2,
    descriptionAr: "تحضير وإرسال رسالة أو بريد بعد تأكيد المستخدم",
    descriptionEn: "Draft and send a message/email through an approved app. Always requires explicit confirmation.",
    parameters: {
      channel: { type: Type.STRING, description: "'email' or 'message'" },
      recipient: { type: Type.STRING, description: "Target address or contact" },
      subject: { type: Type.STRING, description: "Optional subject" },
      body: { type: Type.STRING, description: "Message body" },
    },
    required: ["channel", "recipient", "body"],
  },
];

export const TOOL_BY_NAME = new Map<string, DesktopToolSpec>(
  DESKTOP_TOOL_SPECS.map(spec => [spec.name, spec])
);

export const TOOL_BY_GEMINI_FN = new Map<string, DesktopToolSpec>(
  DESKTOP_TOOL_SPECS.map(spec => [spec.geminiFnName, spec])
);

export const BLOCKED_PATTERNS = [
  /powershell/i,
  /\bcmd(\.exe)?\b/i,
  /\bwscript\b/i,
  /\bcscript\b/i,
  /\bregedit\b/i,
  /\breg(\.exe)?\b/i,
  /\\windows\\system32/i,
  /\\appdata\\local\\google\\chrome\\user data/i,
  /\\appdata\\roaming\\mozilla\\firefox/i,
  /\blsass\b/i,
  /\brundll32\b/i,
  /\bmshta\b/i,
  /\bcertutil\b/i,
];

export function isSensitivePathOrCommand(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return BLOCKED_PATTERNS.some(re => re.test(value));
}

export function sanitizePermissions(raw: unknown): DevicePermissions {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    apps: src.apps === undefined ? DEFAULT_DEVICE_PERMISSIONS.apps : src.apps === true,
    web: src.web === undefined ? DEFAULT_DEVICE_PERMISSIONS.web : src.web === true,
    filesRead: src.filesRead === undefined ? DEFAULT_DEVICE_PERMISSIONS.filesRead : src.filesRead === true,
    filesWrite: src.filesWrite === undefined ? DEFAULT_DEVICE_PERMISSIONS.filesWrite : src.filesWrite === true,
    filesDelete: src.filesDelete === true,
    office: src.office === undefined ? DEFAULT_DEVICE_PERMISSIONS.office : src.office === true,
    screenCapture: src.screenCapture === true,
    mouseKeyboard: src.mouseKeyboard === true,
    comms: src.comms === true,
  };
}

/**
 * Generates Gemini Live function declarations ONLY for tools currently permitted
 * on the user's selected paired Windows device.
 */
export function buildGeminiDesktopToolDeclarations(permissions: DevicePermissions) {
  return DESKTOP_TOOL_SPECS.filter(spec => permissions[spec.permission] === true).map(spec => ({
    name: spec.geminiFnName,
    description: `${spec.descriptionEn} (${spec.descriptionAr})${
      spec.riskTier === 2 ? " Requires user confirmation on the Windows device before running." : ""
    }`,
    parameters: {
      type: Type.OBJECT,
      properties: spec.parameters,
      required: spec.required,
    },
  }));
}

export interface DesktopCommandReceipt {
  commandId: string;
  tool: DesktopToolName;
  status: "ok" | "denied" | "confirmation_required" | "cancelled" | "offline" | "timeout" | "error" | "stopped";
  message: string;
  data?: Record<string, unknown>;
  executedAt: string;
}

export interface PublicDeviceSummary {
  deviceId: string;
  deviceName: string;
  osVersion: string;
  agentVersion: string;
  permissions: DevicePermissions;
  allowedFolders: string[];
  online: boolean;
  controlPaused: boolean;
  pairedAt: string;
  lastSeenAt: string;
}

export interface DeviceAuditEntry {
  id: string;
  deviceId: string;
  deviceName: string;
  tool: string;
  status: DesktopCommandReceipt["status"];
  summary: string;
  createdAt: string;
}
