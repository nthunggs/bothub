// Ảnh và tệp nhân viên gửi kèm: nhận dạng theo nội dung (không tin đuôi tên hay Content-Type do trình duyệt khai), lưu trên đĩa của máy chủ,
// và ký địa chỉ ngắn hạn cho app sàn tải về. Không ghi nội dung tệp hay tên tệp ra log.
import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config.js';

export const MAX_FILES = 10;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Tổng thân yêu cầu cho một lần gửi (máy chủ chỉ có 320 MB RAM, nên không cho 10 tệp 25 MB cùng lúc). */
export const MAX_UPLOAD_BODY_BYTES = 30 * 1024 * 1024;
const MAX_NAME_LEN = 120;
/** Địa chỉ ký cho app sàn có hiệu lực 10 phút (đủ cho app tải tệp lúc nhận lệnh gửi). */
export const SIGNED_URL_TTL_SECONDS = 600;

export type FileKind = 'image' | 'file';

export interface Sniffed {
  kind: FileKind;
  mime: string;
  ext: string;
}

type Family = 'jpeg' | 'png' | 'gif' | 'webp' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'text';

const FAMILIES: Record<Family, { kind: FileKind; mime: string; ext: string; names: string[] }> = {
  jpeg: { kind: 'image', mime: 'image/jpeg', ext: 'jpg', names: ['jpg', 'jpeg'] },
  png: { kind: 'image', mime: 'image/png', ext: 'png', names: ['png'] },
  gif: { kind: 'image', mime: 'image/gif', ext: 'gif', names: ['gif'] },
  webp: { kind: 'image', mime: 'image/webp', ext: 'webp', names: ['webp'] },
  pdf: { kind: 'file', mime: 'application/pdf', ext: 'pdf', names: ['pdf'] },
  docx: { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx', names: ['docx'] },
  xlsx: { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx', names: ['xlsx'] },
  pptx: { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx', names: ['pptx'] },
  // Định dạng Office cũ (doc, xls, ppt, vỏ OLE) không nhận: không phân biệt chắc được với MSI và các tệp cài đặt cùng vỏ, và macro dễ chạy
  text: { kind: 'file', mime: 'text/plain', ext: 'txt', names: ['txt', 'csv'] },
};

/** Tên các mục trong thư mục trung tâm của zip (cuối tệp); null nếu không phải zip đọc được. */
function zipEntryNames(b: Buffer): string[] | null {
  const min = Math.max(0, b.length - 65557);
  let eocd = -1;
  for (let i = b.length - 22; i >= min; i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = b.readUInt16LE(eocd + 10);
  let at = b.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count && names.length < 10_000; i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLen = b.readUInt16LE(at + 28);
    const next = at + 46 + nameLen + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    if (next > b.length) return null;
    names.push(b.toString('utf8', at + 46, at + 46 + nameLen));
    at = next;
  }
  return names;
}

const startsWith = (b: Buffer, sig: number[], at = 0): boolean => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);

function familyOf(b: Buffer): Family | null {
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38]) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'gif';
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04])) {
    // docx, xlsx, pptx là gói Office (zip): đọc thư mục trung tâm, phải có [Content_Types].xml và thư mục đúng loại
    const names = zipEntryNames(b);
    if (!names?.includes('[Content_Types].xml')) return null;
    if (names.includes('word/document.xml')) return 'docx';
    if (names.includes('xl/workbook.xml')) return 'xlsx';
    if (names.some((n) => n.startsWith('ppt/slides/'))) return 'pptx';
    return null;
  }
  // Chữ thuần (txt, csv): không có byte 0 và đọc được UTF-8
  if (b.length > 0 && !b.includes(0)) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(b);
      return 'text';
    } catch {
      return null;
    }
  }
  return null;
}

/** Tên hiển thị an toàn: bỏ đường dẫn, ký tự điều khiển và ký tự dễ gây lỗi header; cắt còn 120 ký tự. */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // Bỏ ký tự điều khiển, ký tự đảo chiều chữ (đổi "gpj.exe" thành "exe.jpg" khi hiển thị), ký tự vô hình
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff"<>|:*?]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  if (!cleaned) return 'tep';
  if (cleaned.length <= MAX_NAME_LEN) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const ext = dot > 0 && cleaned.length - dot <= 10 ? cleaned.slice(dot) : '';
  return cleaned.slice(0, MAX_NAME_LEN - ext.length) + ext;
}

export type SniffResult = ({ ok: true } & Sniffed) | { ok: false; error: string };

/** Nhận dạng theo nội dung; đuôi tên phải khớp loại thật (exe đổi đuôi pdf, docx đổi đuôi xlsx đều bị từ chối). */
export function sniffFile(data: Buffer, name: string): SniffResult {
  const shown = cleanFileName(name);
  if (data.length === 0) return { ok: false, error: `Tệp "${shown}" rỗng` };
  const fam = familyOf(data);
  const ext = shown.includes('.') ? shown.slice(shown.lastIndexOf('.') + 1).toLowerCase() : '';
  if (!fam || !FAMILIES[fam].names.includes(ext)) {
    return { ok: false, error: `Tệp "${shown}" không đúng loại cho phép (ảnh jpg, png, webp, gif; tệp pdf, docx, xlsx, pptx, txt, csv) hoặc nội dung không khớp đuôi tên` };
  }
  const f = FAMILIES[fam];
  const limit = f.kind === 'image' ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (data.length > limit) return { ok: false, error: `${f.kind === 'image' ? 'Ảnh' : 'Tệp'} "${shown}" quá ${limit / 1024 / 1024} MB` };
  return { ok: true, kind: f.kind, mime: f.mime, ext: fam === 'text' ? ext : f.ext };
}

/** Một tệp đã lưu của tin đi. `path` tính từ thư mục lưu trữ. */
export interface OutgoingFile {
  id: string;
  kind: FileKind;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  path: string;
}

export function uploadDir(): string {
  return path.resolve(process.env.UPLOAD_DIR || 'data/uploads');
}

/** Chỉ nhận đường dẫn nằm trong thư mục lưu trữ (chống đường dẫn thoát ra ngoài do dữ liệu hỏng). */
function resolveStored(rel: string): string {
  const root = uploadDir();
  const full = path.resolve(root, rel);
  if (!full.startsWith(root + path.sep)) throw new Error('storage_path_invalid');
  return full;
}

export async function storeFile(data: Buffer, sniffed: Sniffed, name: string, now = new Date()): Promise<OutgoingFile> {
  const id = randomUUID();
  const rel = path.join('outgoing', `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`, `${id}.${sniffed.ext}`);
  const full = resolveStored(rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data, { flag: 'wx', mode: 0o640 });
  return { id, kind: sniffed.kind, name: cleanFileName(name), mime: sniffed.mime, size: data.length, sha256: createHash('sha256').update(data).digest('hex'), path: rel };
}

export async function readStored(rel: string): Promise<Buffer> {
  return readFile(resolveStored(rel));
}

export const storedFullPath = resolveStored;

export async function removeStored(files: OutgoingFile[]): Promise<void> {
  await Promise.all(files.map((f) => rm(resolveStored(f.path), { force: true }).catch(() => undefined)));
}

/** Bản rút gọn ghi vào messages.attachments: giao diện đủ để vẽ, không lộ đường dẫn đĩa. */
export const attachmentJson = (f: OutgoingFile): { type: FileKind; file_id: string; name: string; mime: string; size: number } => ({ type: f.kind, file_id: f.id, name: f.name, mime: f.mime, size: f.size });

// ---- Địa chỉ ký ngắn hạn cho app sàn tải tệp ----

// Khoá ký riêng cho địa chỉ tệp, tách từ SESSION_SECRET bằng HKDF: lộ chữ ký ở đây không giúp giả phiên và ngược lại
let fileKey: Buffer | null = null;
const urlKey = (): Buffer => (fileKey ??= Buffer.from(hkdfSync('sha256', env().SESSION_SECRET, 'bot-cs', 'outgoing-file-url/v1', 32)));
const sigOf = (id: string, exp: number): string => createHmac('sha256', urlKey()).update(`${id}|${exp}`).digest('hex');

export function signedFileUrl(id: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SIGNED_URL_TTL_SECONDS;
  return `${env().APP_ORIGIN.replace(/\/$/, '')}/files/out/${id}?exp=${exp}&sig=${sigOf(id, exp)}`;
}

export function verifyFileSig(id: string, exp: string | undefined, sig: string | undefined, nowMs = Date.now()): boolean {
  if (!exp || !sig || !/^\d{9,11}$/.test(exp) || Number(exp) < Math.floor(nowMs / 1000)) return false;
  const a = Buffer.from(sigOf(id, Number(exp)));
  const b = Buffer.from(sig.toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

export const FILE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Dọn tệp mồ côi: tệp trong thư mục lưu trữ không còn dòng outgoing_attachments nào trỏ tới (tin đã bị dọn theo hạn lưu, gian đã xoá,
 * hay lần gửi hỏng giữa chừng) và cũ hơn `minAgeMs`. `knownIds` trả về tập id còn dùng trong danh sách id đưa vào. Trả số tệp đã xoá.
 */
export async function sweepOrphanFiles(knownIds: (ids: string[]) => Promise<Set<string>>, minAgeMs = 3_600_000, now = Date.now()): Promise<number> {
  const root = path.join(uploadDir(), 'outgoing');
  let removed = 0;
  let months: string[];
  try {
    months = await readdir(root);
  } catch {
    return 0;
  }
  for (const month of months) {
    const dirPath = path.join(root, month);
    // Chỉ thư mục thật nằm trong thư mục lưu tệp; liên kết (symlink) ra ngoài bị bỏ qua
    if (!(await lstat(dirPath).catch(() => null))?.isDirectory()) continue;
    let names: string[];
    try {
      names = await readdir(dirPath);
    } catch {
      continue;
    }
    const old: { id: string; full: string }[] = [];
    for (const name of names) {
      const id = name.slice(0, name.lastIndexOf('.'));
      const full = path.join(dirPath, name);
      if (!FILE_ID_RE.test(id)) continue; // không phải tệp do mình tạo: để nguyên
      const st = await lstat(full).catch(() => null);
      if (st?.isFile() && now - st.mtimeMs >= minAgeMs) old.push({ id, full });
    }
    for (let i = 0; i < old.length; i += 500) {
      const batch = old.slice(i, i + 500);
      const used = await knownIds(batch.map((f) => f.id));
      for (const f of batch) {
        if (used.has(f.id)) continue;
        await rm(f.full, { force: true });
        removed++;
      }
    }
  }
  return removed;
}
