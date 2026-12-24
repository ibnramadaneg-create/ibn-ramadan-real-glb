/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Type } from '../../genaiProxy';
import { getCharacterActivity, setCharacterActivity } from '../../lib/character-activity';

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGES = 6;
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per image
const EXTRACTION_TIMEOUT_MS = 25000;
const EXCEL_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NUMERIC_CELL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

interface UploadedImage {
  id: string;
  name: string;
  mimeType: string;
  base64: string;
  previewUrl: string;
}

interface ExtractedTable {
  sheetName: string;
  headers: string[];
  rows: (string | number)[][];
}

export interface ExcelConverterModalProps {
  open: boolean;
  onClose: () => void;
}

function sanitizeSheetName(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'البيانات').slice(0, 31);
}

function normalizeCell(value: unknown): string | number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  const str = String(value ?? '').trim();
  if (!str) return '';
  // Convert clean numbers to numeric cells while keeping leading-zero IDs/phones as text
  if (NUMERIC_CELL_RE.test(str) && str.length <= 15) {
    const parsed = Number(str);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return str;
}

function sanitizeForSpreadsheet(cell: string | number): string | number {
  if (typeof cell === 'string' && FORMULA_PREFIX_RE.test(cell)) {
    return `'${cell}`;
  }
  return cell;
}

function extractResponseText(response: any): string {
  if (typeof response?.text === 'string' && response.text.trim()) {
    return response.text;
  }
  const parts = response?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts
      .map((p: any) => (typeof p?.text === 'string' && !p?.thought ? p.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('تعذرت قراءة الصورة.'));
      }
    };
    reader.onerror = () => reject(new Error('تعذرت قراءة الصورة.'));
    reader.readAsDataURL(file);
  });
}

function buildAutoColWidths(headers: string[], rows: (string | number)[][]) {
  return headers.map((header, colIdx) => {
    let maxLen = Array.from(header).length;
    for (const row of rows) {
      const len = Array.from(String(row[colIdx] ?? '')).length;
      if (len > maxLen) maxLen = len;
    }
    return { wch: Math.min(44, Math.max(12, maxLen + 4)) };
  });
}

function getClientId(): string {
  try {
    if (typeof sessionStorage !== 'undefined') {
      let id = sessionStorage.getItem('__ais_cid');
      if (!id || !/^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
        id =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
        sessionStorage.setItem('__ais_cid', id);
      }
      return id;
    }
  } catch {}
  return 'anonclient0001';
}

function parseJsonSafely(rawText: string): any {
  const stripped = rawText
    .replace(/```(?:json)?\s*([\s\S]*?)```/gi, '$1')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(stripped);
  } catch {
    const startIdx = stripped.indexOf('{');
    const endIdx = stripped.lastIndexOf('}');
    if (startIdx !== -1 && endIdx > startIdx) {
      return JSON.parse(stripped.slice(startIdx, endIdx + 1));
    }
    throw new SyntaxError('Invalid JSON response');
  }
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function tryParseSimpleTextTable(text: string): ExtractedTable | null {
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  // 1) Tab / semicolon / comma delimited rows
  for (const delimiter of ['\t', ';', ',', '،']) {
    if (lines.length >= 2 && lines.every(l => l.includes(delimiter))) {
      const parsedRows = lines.map(l => splitDelimitedLine(l, delimiter));
      const maxCols = Math.max(...parsedRows.map(r => r.length));
      if (maxCols >= 2) {
        const headers = parsedRows[0].map((h, i) => h || `عمود ${i + 1}`);
        while (headers.length < maxCols) {
          headers.push(`عمود ${headers.length + 1}`);
        }
        const rows = parsedRows
          .slice(1)
          .map(r => headers.map((_, idx) => normalizeCell(r[idx] ?? '')));
        return {
          sheetName: 'البيانات',
          headers,
          rows,
        };
      }
    }
  }

  // 2) Simple "key: value" lines
  const kvPairs: [string, string][] = [];
  for (const line of lines) {
    const match = line.match(/^([^:：]+)[:：]\s*(.*)$/);
    if (!match) return null;
    const key = match[1].trim();
    const val = match[2].trim();
    if (!key) return null;
    kvPairs.push([key, val]);
  }
  if (kvPairs.length >= 1) {
    return {
      sheetName: 'البيانات',
      headers: ['الحقل', 'القيمة'],
      rows: kvPairs.map(([k, v]) => [k, normalizeCell(v)]),
    };
  }

  return null;
}

function getArabicExtractionError(err: any, statusCode?: number): string {
  const rawMsg = typeof err?.message === 'string' ? err.message : String(err ?? '');
  const lower = rawMsg.toLowerCase();

  if (err?.name === 'TimeoutError' || rawMsg === 'EXTRACTION_TIMEOUT' || lower.includes('abort')) {
    return 'استغرق تحليل البيانات وقتاً أطول من اللازم (أكثر من 25 ثانية). جرّب صورة أصغر أو نصاً أقصر وحاول مرة أخرى.';
  }
  if (
    lower.includes('high demand') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded')
  ) {
    return 'خدمة التحليل تشهد ضغطاً مؤقتاً حالياً. يرجى المحاولة مرة أخرى بعد لحظات.';
  }
  if (
    statusCode === 503 ||
    lower.includes('api key is not configured') ||
    lower.includes('api_key_invalid') ||
    lower.includes('missing gemini_api_key')
  ) {
    return 'خدمة التحليل غير متاحة حالياً بسبب إعداد مفتاح API على الخادم.';
  }
  if (
    statusCode === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return 'تم تجاوز حد الاستخدام المؤقت لخدمة التحليل. انتظر قليلاً ثم حاول مرة أخرى.';
  }
  if (statusCode === 403 || lower.includes('permission_denied')) {
    return 'تعذر الوصول إلى خدمة التحليل بسبب صلاحيات مفتاح API.';
  }
  if (statusCode === 404 || lower.includes('not_found') || lower.includes('no longer available')) {
    return 'نموذج التحليل المطلوب غير متاح حالياً. يرجى المحاولة لاحقاً.';
  }
  if (statusCode === 413 || lower.includes('payload too large') || lower.includes('entity too large')) {
    return 'حجم الصور المرفوعة كبير جداً. جرّب رفع عدد أقل من الصور أو ضغطها.';
  }
  if (err instanceof SyntaxError || lower.includes('invalid json')) {
    return 'تم استلام استجابة غير صالحة من خدمة التحليل. جرّب إعادة المحاولة أو تبسيط المدخلات.';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network')) {
    return 'تعذر الاتصال بالخادم. تأكد من اتصال الإنترنت وحاول مرة أخرى.';
  }
  if (statusCode && statusCode >= 500) {
    return `حدث خطأ من الخادم أثناء تحليل البيانات (${statusCode}). حاول مرة أخرى بعد قليل.`;
  }
  if (rawMsg && /[\u0600-\u06FF]/.test(rawMsg)) {
    return rawMsg;
  }
  return 'حدث خطأ أثناء تحليل البيانات. تأكد من وضوح الصورة أو صياغة النص وحاول مرة أخرى.';
}

export default function ExcelConverterModal({
  open,
  onClose,
}: ExcelConverterModalProps) {
  const [images, setImages] = useState<UploadedImage[]>([]);
  const [rawText, setRawText] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [table, setTable] = useState<ExtractedTable | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Abort any in-flight request when the modal closes or unmounts
  useEffect(() => {
    if (!open && abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setLoading(false);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  // Close with Escape without affecting any active Gemini Live session
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const addFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      setError(null);
      const remainingSlots = MAX_IMAGES - images.length;
      if (remainingSlots <= 0) {
        setError(`الحد الأقصى هو ${MAX_IMAGES} صور في المرة الواحدة.`);
        return;
      }

      const nextImages: UploadedImage[] = [];
      let rejectedMessage: string | null = null;

      for (const file of incoming.slice(0, remainingSlots)) {
        if (!ALLOWED_MIME_TYPES.has(file.type)) {
          rejectedMessage = 'يُسمح فقط برفع صور بصيغة PNG أو JPG أو WebP.';
          continue;
        }
        if (file.size > MAX_FILE_BYTES) {
          rejectedMessage = `حجم الصورة "${file.name}" يتجاوز الحد المسموح (10 ميجابايت).`;
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const commaIdx = dataUrl.indexOf(',');
          if (commaIdx === -1) {
            rejectedMessage = 'تعذرت قراءة إحدى الصور المرفوعة.';
            continue;
          }
          const base64 = dataUrl.slice(commaIdx + 1);
          nextImages.push({
            id: `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            name: file.name,
            mimeType: file.type,
            base64,
            previewUrl: dataUrl,
          });
        } catch {
          rejectedMessage = 'تعذرت قراءة إحدى الصور المرفوعة.';
        }
      }

      if (incoming.length > remainingSlots && !rejectedMessage) {
        rejectedMessage = `تمت إضافة أول ${remainingSlots} صور فقط (الحد الأقصى ${MAX_IMAGES} صور).`;
      }

      if (nextImages.length > 0) {
        setImages(prev => [...prev, ...nextImages]);
      }
      if (rejectedMessage) {
        setError(rejectedMessage);
      }
    },
    [images.length]
  );

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    if (ev.target.files) {
      void addFiles(ev.target.files);
      ev.target.value = '';
    }
  };

  const handleDragOver = (ev: DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (ev: DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (ev: DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    setIsDragging(false);
    if (ev.dataTransfer.files?.length) {
      void addFiles(ev.dataTransfer.files);
    }
  };

  const handleRemoveImage = (id: string) => {
    setImages(prev => prev.filter(img => img.id !== id));
  };

  const handleExtract = async () => {
    const trimmedText = rawText.trim();
    if (images.length === 0 && !trimmedText) {
      setError('من فضلك ارفع صورة واحدة على الأقل أو اكتب البيانات النصية أولاً.');
      return;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setError(null);
    setLoading(true);
    setCharacterActivity('executing');
    setTable(null);

    let timeoutId: number | null = null;
    let responseStatus: number | undefined;
    let timedOut = false;

    try {
      const parts: any[] = images.map(img => ({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64,
        },
      }));

      const instructionLines = [
        'You are a precision data-extraction engine for converting images of tables, invoices, notes, screenshots, and raw text lists into structured Excel spreadsheet JSON.',
        'Extract ALL visible rows, columns, numbers, dates, and Arabic/English text accurately.',
        'Do NOT invent, fabricate, or guess missing data. Use an empty string "" for genuinely blank cells.',
        'Keep Arabic text exact and cleanly formatted. Preserve phone numbers and codes with leading zeros intact.',
        'Combine data from all attached images and any provided text into a single coherent table.',
        'Return strictly valid JSON matching the schema: { "sheetName": string, "headers": string[], "rows": string[][] }.',
        'Use a short descriptive Arabic sheetName (max 31 chars) when the data is in Arabic, without special characters (\\ / * ? : [ ]).',
        'Every row in rows MUST have the exact same length as headers.',
      ];

      if (trimmedText) {
        instructionLines.push(`\nRaw user-provided text/data:\n"""\n${trimmedText}\n"""`);
      }

      parts.push({ text: instructionLines.join('\n') });

      const buildRequestPayload = (model: string) => ({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          responseMimeType: 'application/json',
          ...(model === 'gemini-helium'
            ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
            : {}),
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              sheetName: {
                type: Type.STRING,
                description: 'Concise Arabic or English sheet name (max 31 characters).',
              },
              headers: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Ordered column header titles.',
              },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                description: 'All extracted table rows aligned to headers.',
              },
            },
            required: ['sheetName', 'headers', 'rows'],
          },
        },
      });

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = window.setTimeout(() => {
          timedOut = true;
          controller.abort();
          const timeoutErr = new Error('EXTRACTION_TIMEOUT');
          timeoutErr.name = 'TimeoutError';
          reject(timeoutErr);
        }, EXTRACTION_TIMEOUT_MS);
      });

      const isTransientModelError = (err: any) => {
        const m = String(err?.message ?? '').toLowerCase();
        return (
          m.includes('high demand') ||
          m.includes('unavailable') ||
          m.includes('overloaded') ||
          m.includes('"code":503')
        );
      };

      const fetchPromise = (async () => {
        let lastErr: any;
        for (let i = 0; i < EXCEL_MODELS.length; i++) {
          const model = EXCEL_MODELS[i];
          try {
            const res = await fetch('/api/generate-content', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-client-id': getClientId(),
              },
              body: JSON.stringify(buildRequestPayload(model)),
              signal: controller.signal,
            });
            responseStatus = res.status;

            const rawBody = await res.text();
            let data: any = {};
            if (rawBody) {
              try {
                data = JSON.parse(rawBody);
              } catch {
                if (!res.ok) {
                  throw new Error(`HTTP ${res.status}: ${rawBody.slice(0, 200)}`);
                }
                throw new SyntaxError('Invalid JSON response from server');
              }
            }
            if (!res.ok) {
              throw new Error(data?.error || `Request failed with status ${res.status}`);
            }
            return data;
          } catch (err: any) {
            lastErr = err;
            const canRetryNext =
              i < EXCEL_MODELS.length - 1 &&
              !controller.signal.aborted &&
              isTransientModelError(err);
            if (!canRetryNext) {
              throw err;
            }
            console.warn(
              `[ExcelConverterModal] ${model} temporarily unavailable, retrying fallback model...`
            );
          }
        }
        throw lastErr;
      })();

      const response = await Promise.race([fetchPromise, timeoutPromise]);

      const rawJsonText = extractResponseText(response);
      if (!rawJsonText) {
        throw new Error('لم يتم إرجاع أي بيانات من التحليل.');
      }

      const parsed = parseJsonSafely(rawJsonText);
      const rawHeaders = Array.isArray(parsed?.headers) ? parsed.headers : [];
      const headers = rawHeaders.map(
        (h: unknown, idx: number) => String(h ?? '').trim() || `عمود ${idx + 1}`
      );

      if (headers.length === 0) {
        throw new Error('لم يتم العثور على أعمدة أو بيانات جدولية واضحة.');
      }

      const rawRows = Array.isArray(parsed?.rows) ? parsed.rows : [];
      const rows: (string | number)[][] = rawRows
        .filter((row: unknown) => Array.isArray(row))
        .map((row: unknown[]) =>
          headers.map((_: string, idx: number) => normalizeCell(row[idx]))
        );

      setTable({
        sheetName: sanitizeSheetName(parsed?.sheetName),
        headers,
        rows,
      });
      setCharacterActivity('success', 2200);
    } catch (err: any) {
      if (controller.signal.aborted && !timedOut) {
        // User closed modal or started a newer extraction request
        return;
      }
      setCharacterActivity('error', 3000);
      console.error('[ExcelConverterModal] extraction error:', {
        status: responseStatus,
        error: err,
      });

      const baseErrorMsg = getArabicExtractionError(err, responseStatus);

      // If the user provided simple text without images and the AI call failed/timed out,
      // offer a local parsed table while clearly reporting the AI failure.
      if (images.length === 0 && trimmedText) {
        const localTable = tryParseSimpleTextTable(trimmedText);
        if (localTable) {
          setTable(localTable);
          setError(`${baseErrorMsg} — تم تنظيم النص البسيط محلياً في الجدول أدناه.`);
          return;
        }
      }

      setError(baseErrorMsg);
    } finally {
      if (getCharacterActivity() === 'executing') setCharacterActivity(null);
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setLoading(false);
    }
  };

  const handleDownload = async () => {
    if (!table) return;
    try {
      const XLSX = await import('xlsx');
      const safeHeaders = table.headers.map(sanitizeForSpreadsheet);
      const safeRows = table.rows.map(row => row.map(sanitizeForSpreadsheet));
      const aoa: (string | number)[][] = [safeHeaders, ...safeRows];

      const worksheet = XLSX.utils.aoa_to_sheet(aoa);
      worksheet['!cols'] = buildAutoColWidths(table.headers, table.rows);
      (worksheet as any)['!views'] = [{ RTL: true }];

      const workbook = XLSX.utils.book_new();
      workbook.Workbook = { Views: [{ RTL: true }] };
      XLSX.utils.book_append_sheet(workbook, worksheet, table.sheetName);

      XLSX.writeFile(workbook, 'ibn-ramadan-data.xlsx');
    } catch (err) {
      console.error('[ExcelConverterModal] xlsx export error:', err);
      setError('تعذر إنشاء ملف Excel للتحميل. يرجى إعادة المحاولة.');
    }
  };

  const handleReset = () => {
    setImages([]);
    setRawText('');
    setTable(null);
    setError(null);
  };

  if (!open) return null;

  return (
    <div
      className="excel-modal-backdrop"
      role="presentation"
      onClick={ev => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        className="excel-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="excel-modal-title"
        dir="rtl"
      >
        <div className="excel-modal-header">
          <div className="excel-modal-heading">
            <span className="excel-modal-icon-badge" aria-hidden="true">
              <span className="material-symbols-outlined">table_chart</span>
            </span>
            <div>
              <h2 id="excel-modal-title" className="excel-modal-title">
                تحويل صورة أو نص إلى إكسيل
              </h2>
              <p className="excel-modal-subtitle">
                ارفع صور جداول أو فواتير أو اكتب البيانات وسنستخرجها كملف Excel منظم <span dir="ltr">(.xlsx)</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            className="excel-modal-close"
            onClick={onClose}
            aria-label="إغلاق النافذة"
            title="إغلاق"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="excel-modal-body">
          {/* Image upload zone */}
          <div className="excel-section">
            <label className="excel-label">صور الجداول أو الفواتير (اختياري)</label>
            <div
              className={`excel-dropzone${isDragging ? ' is-dragging' : ''}`}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={ev => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              role="button"
              tabIndex={0}
              aria-label="رفع صور بصيغة PNG أو JPG أو WebP"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="excel-file-input"
                onChange={handleFileChange}
              />
              <span className="material-symbols-outlined excel-dropzone-icon" aria-hidden="true">
                add_photo_alternate
              </span>
              <span className="excel-dropzone-title">
                اضغط لاختيار الصور أو اسحبها وأفلتها هنا
              </span>
              <span className="excel-dropzone-hint">
                PNG / JPG / WebP — حتى {MAX_IMAGES} صور (10 ميجابايت للصورة)
              </span>
            </div>

            {images.length > 0 && (
              <ul className="excel-thumb-grid" aria-label="الصور المرفوعة">
                {images.map(img => (
                  <li key={img.id} className="excel-thumb-card">
                    <img
                      src={img.previewUrl}
                      alt={img.name}
                      className="excel-thumb-img"
                    />
                    <button
                      type="button"
                      className="excel-thumb-remove"
                      onClick={ev => {
                        ev.stopPropagation();
                        handleRemoveImage(img.id);
                      }}
                      aria-label={`حذف ${img.name}`}
                      title="حذف الصورة"
                    >
                      <span className="material-symbols-outlined">close</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Raw text input */}
          <div className="excel-section">
            <label htmlFor="excel-raw-text" className="excel-label">
              بيانات نصية أو قوائم (اختياري)
            </label>
            <textarea
              id="excel-raw-text"
              className="excel-textarea"
              rows={4}
              value={rawText}
              onChange={ev => setRawText(ev.target.value)}
              placeholder="اكتب أو الصق البيانات هنا... مثال: أسماء عملاء، منتجات وأسعار، مبيعات يومية، أو ملاحظات عشوائية"
            />
          </div>

          {error && (
            <div className="excel-error-box" role="alert">
              <span className="material-symbols-outlined" aria-hidden="true">
                error
              </span>
              <span>{error}</span>
            </div>
          )}

          {/* Actions */}
          <div className="excel-actions-row">
            <button
              type="button"
              className="excel-primary-btn"
              onClick={() => void handleExtract()}
              disabled={loading}
            >
              {loading ? (
                <>
                  <span className="excel-spinner" aria-hidden="true" />
                  <span>جاري تحليل البيانات...</span>
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined" aria-hidden="true">
                    auto_awesome
                  </span>
                  <span>استخراج وتوليد ملف Excel</span>
                </>
              )}
            </button>

            {(images.length > 0 || rawText || table) && (
              <button
                type="button"
                className="excel-secondary-btn"
                onClick={handleReset}
                disabled={loading}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  restart_alt
                </span>
                <span>مسح</span>
              </button>
            )}
          </div>

          {/* Interactive Preview Table */}
          {table && (
            <div className="excel-preview-card">
              <div className="excel-preview-header">
                <div className="excel-preview-meta">
                  <span className="excel-preview-sheet">{table.sheetName}</span>
                  <span className="excel-preview-stats">
                    {table.rows.length} صف × {table.headers.length} عمود
                  </span>
                </div>
                <button
                  type="button"
                  className="excel-download-btn"
                  onClick={() => void handleDownload()}
                >
                  <span className="material-symbols-outlined" aria-hidden="true">
                    download
                  </span>
                  <span>تحميل ملف Excel <span dir="ltr">(.xlsx)</span></span>
                </button>
              </div>

              <div className="excel-table-scroll">
                <table className="excel-preview-table">
                  <thead>
                    <tr>
                      {table.headers.map((header, idx) => (
                        <th key={`${header}_${idx}`} scope="col">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={table.headers.length}
                          className="excel-empty-cell"
                        >
                          تم استخراج العناوين فقط بدون صفوف بيانات.
                        </td>
                      </tr>
                    ) : (
                      table.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx}>{cell === '' ? '—' : String(cell)}</td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
