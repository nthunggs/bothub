// Ảnh và tệp (tài liệu, video, tin thoại) WhatsApp qua cầu nối. Nội dung WhatsApp được mã hoá nên botHub không có địa chỉ xem trực tiếp; cầu nối KHÔNG giữ nội dung lâu dài
// mà giữ "tham chiếu" nhỏ (địa chỉ trên máy chủ WhatsApp + khoá giải mã, mã hoá bằng khoá gốc) và chỉ tải, giải mã khi có người mở xem.
// Tham chiếu giữ 7 ngày tính từ lúc tin được gửi (không phải lúc ghi), quá hạn thì không tải được nữa và bị xoá. Bản vừa giải mã nằm trong bộ nhớ đệm trên đĩa vài giờ rồi bị xoá.
//   refs/<tài khoản>/<mã>.json   tham chiếu mã hoá (REF_KEEP_MS)
//   view/<tài khoản>/<mã>.<đuôi> bộ nhớ đệm đã giải mã (VIEW_KEEP_MS); ảnh theo đuôi ảnh, loại khác là .bin
//   <gốc cũ>/<tài khoản>/...     ảnh khách gửi đã tải sẵn từ trước (LEGACY_KEEP_MS, không ghi thêm)
import { lstat, mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractMessageContent } from 'baileys';
import type { WAMessage } from 'baileys';
import { decrypt, encrypt } from './security.js';

export type MediaKind = 'image' | 'document' | 'video' | 'audio';
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
/** Tệp không phải ảnh (tài liệu, video, tin thoại): lớn hơn thì không giữ tham chiếu */
export const FILE_MAX_BYTES = 50 * 1024 * 1024;
export const maxBytesOf = (kind: MediaKind): number => (kind === 'image' ? MEDIA_MAX_BYTES : FILE_MAX_BYTES);
/** Hạn lưu tệp khách gửi: 7 ngày kể từ lúc tin được gửi */
export const REF_KEEP_MS = 7 * 24 * 3600_000;
export const LEGACY_KEEP_MS = 7 * 24 * 3600_000;
export const VIEW_KEEP_MS = 3 * 3600_000;
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const ACCOUNT_RE = /^wa_\d{5,20}$/;
const MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const EXT_MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Đủ để tải lại và giải mã một ảnh từ máy chủ WhatsApp (không có chính ảnh) */
export interface MediaRef {
  /** Thiếu = ảnh (tham chiếu ghi trước khi có tệp khác) */
  kind?: MediaKind;
  /** Tên tài liệu do người gửi đặt (chỉ để hiện) */
  fileName?: string;
  jid: string;
  fromMe: boolean;
  mime: string;
  length: number;
  url: string | null;
  directPath: string | null;
  mediaKey: string;
  fileEncSha256: string | null;
  fileSha256: string | null;
  mediaKeyTimestamp: number | null;
}

const asNumber = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(typeof v === 'object' && 'toString' in (v as object) ? String(v) : v);
  return Number.isFinite(n) ? n : null;
};
const b64 = (v: Uint8Array | null | undefined): string | null => (v && v.length ? Buffer.from(v).toString('base64') : null);

const SAFE_MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,80}$/;
// eslint-disable-next-line no-control-regex
const NAME_JUNK_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff"<>|:*?\\/]/g;
const cleanName = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const n = (raw.split(/[\\/]/).pop() ?? '').replace(NAME_JUNK_RE, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120);
  return n || undefined;
};

/** Tham chiếu ảnh hoặc tệp của một tin; null khi tin không có tệp hoặc thiếu khoá giải mã */
export function refFromMessage(msg: WAMessage): { id: string; ref: MediaRef } | null {
  const id = msg.key.id;
  const jid = msg.key.remoteJid;
  const c = extractMessageContent(msg.message);
  const kind: MediaKind | null = c?.imageMessage ? 'image' : c?.documentMessage ? 'document' : c?.videoMessage ? 'video' : c?.audioMessage ? 'audio' : null;
  const m = c?.imageMessage ?? c?.documentMessage ?? c?.videoMessage ?? c?.audioMessage;
  const mediaKey = b64(m?.mediaKey);
  if (!id || !jid || !m || !kind || !mediaKey) return null;
  const rawMime = (m.mimetype ?? (kind === 'image' ? 'image/jpeg' : '')).split(';')[0]!.trim().toLowerCase();
  const mime = kind === 'image' ? (MIME_EXT[rawMime] ? rawMime : 'image/jpeg') : SAFE_MIME_RE.test(rawMime) ? rawMime : 'application/octet-stream';
  const fileName = kind === 'document' ? cleanName(c?.documentMessage?.fileName) : undefined;
  return {
    id,
    ref: {
      ...(kind === 'image' ? {} : { kind }), ...(fileName ? { fileName } : {}),
      jid, fromMe: msg.key.fromMe === true, mime, length: asNumber(m.fileLength) ?? 0,
      url: m.url ?? null, directPath: m.directPath ?? null, mediaKey, fileEncSha256: b64(m.fileEncSha256), fileSha256: b64(m.fileSha256),
      mediaKeyTimestamp: asNumber(m.mediaKeyTimestamp),
    },
  };
}

/** Dựng lại tin tối thiểu để Baileys tải và giải mã (downloadMediaMessage) hoặc xin tải lại (updateMediaMessage) */
export function messageFromRef(id: string, r: MediaRef): WAMessage {
  const buf = (s: string | null): Uint8Array | undefined => (s ? Buffer.from(s, 'base64') : undefined);
  const body = {
    url: r.url ?? undefined, directPath: r.directPath ?? undefined, mimetype: r.mime, fileLength: r.length,
    mediaKey: buf(r.mediaKey), fileEncSha256: buf(r.fileEncSha256), fileSha256: buf(r.fileSha256),
    ...(r.mediaKeyTimestamp !== null ? { mediaKeyTimestamp: r.mediaKeyTimestamp } : {}),
  };
  const slot = r.kind === 'document' ? 'documentMessage' : r.kind === 'video' ? 'videoMessage' : r.kind === 'audio' ? 'audioMessage' : 'imageMessage';
  return { key: { remoteJid: r.jid, id, fromMe: r.fromMe }, message: { [slot]: body } } as unknown as WAMessage;
}

export interface VaultOptions {
  refsDir: string;
  viewDir: string;
  legacyDir: string;
  master: string;
  now?: () => number;
}

export type VaultResult = { ok: true; bytes: Buffer; mime: string; kind: MediaKind } | { ok: false; reason: 'not_found' | 'download_failed' };

export class MediaVault {
  private readonly inflight = new Map<string, Promise<VaultResult>>();

  constructor(private readonly o: VaultOptions) {}

  private now = (): number => (this.o.now ?? Date.now)();
  private refPath = (account: string, id: string): string => join(this.o.refsDir, account, `${id}.json`);
  private valid = (account: string, id: string): boolean => ACCOUNT_RE.test(account) && ID_RE.test(id);

  /**
   * Nhớ tham chiếu của một tệp. `atMs` là giờ của tin: hạn 7 ngày tính từ đó (tin cũ hơn hạn thì không ghi gì, coi như đã hết hạn).
   * Trả false khi tệp lớn quá mức cho phép hoặc mã không hợp lệ.
   */
  async saveRef(account: string, id: string, ref: MediaRef, atMs?: number): Promise<boolean> {
    if (!this.valid(account, id) || ref.length > maxBytesOf(ref.kind ?? 'image')) return false;
    const at = atMs !== undefined && Number.isFinite(atMs) && atMs > 0 ? Math.min(atMs, this.now()) : this.now();
    if (this.now() - at > REF_KEEP_MS) return true;
    const dir = join(this.o.refsDir, account);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = this.refPath(account, id);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, encrypt(this.o.master, JSON.stringify(ref)), { mode: 0o600 });
    await rename(tmp, file);
    // Giờ sửa của tệp tham chiếu chính là mốc tính hạn 7 ngày
    if (atMs !== undefined) await utimes(file, at / 1000, at / 1000).catch(() => undefined);
    return true;
  }

  private async readRef(account: string, id: string): Promise<MediaRef | null> {
    try {
      const ref = JSON.parse(decrypt(this.o.master, await readFile(this.refPath(account, id), 'utf8'))) as MediaRef;
      return ref && typeof ref.mediaKey === 'string' && typeof ref.jid === 'string' ? ref : null;
    } catch {
      return null;
    }
  }

  private async readDir(dir: string, id: string): Promise<{ bytes: Buffer; mime: string | null; mtimeMs: number } | null> {
    for (const [ext, mime] of [...Object.entries(EXT_MIME), ['bin', null] as const]) {
      const file = join(dir, `${id}.${ext}`);
      try {
        const [bytes, st] = await Promise.all([readFile(file), stat(file)]);
        return { bytes, mime, mtimeMs: st.mtimeMs };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
    return null;
  }

  /**
   * Ảnh hoặc tệp để hiện: tham chiếu hết hạn 7 ngày thì không còn → bộ nhớ đệm còn hạn → ảnh tải sẵn kiểu cũ → tải và giải mã theo tham chiếu (rồi đệm vài giờ).
   * Nhiều người mở cùng lúc chỉ tải một lần.
   */
  async fetch(account: string, id: string, download: (id: string, ref: MediaRef) => Promise<Buffer>): Promise<VaultResult> {
    if (!this.valid(account, id)) return { ok: false, reason: 'not_found' };
    const refStat = await stat(this.refPath(account, id)).catch(() => null);
    if (refStat && this.now() - refStat.mtimeMs > REF_KEEP_MS) return { ok: false, reason: 'not_found' };
    const view = await this.readDir(join(this.o.viewDir, account), id);
    if (view && this.now() - view.mtimeMs <= VIEW_KEEP_MS) {
      if (view.mime) return { ok: true, bytes: view.bytes, mime: view.mime, kind: 'image' };
      const ref = await this.readRef(account, id);
      if (ref) return { ok: true, bytes: view.bytes, mime: ref.mime, kind: ref.kind ?? 'image' };
    }
    const legacy = await this.readDir(join(this.o.legacyDir, account), id);
    if (legacy?.mime && this.now() - legacy.mtimeMs <= LEGACY_KEEP_MS) return { ok: true, bytes: legacy.bytes, mime: legacy.mime, kind: 'image' };
    const key = `${account}|${id}`;
    let task = this.inflight.get(key);
    if (!task) {
      task = this.loadFromRef(account, id, download).finally(() => this.inflight.delete(key));
      this.inflight.set(key, task);
    }
    return task;
  }

  private async loadFromRef(account: string, id: string, download: (id: string, ref: MediaRef) => Promise<Buffer>): Promise<VaultResult> {
    const ref = await this.readRef(account, id);
    if (!ref) return { ok: false, reason: 'not_found' };
    const kind = ref.kind ?? 'image';
    let bytes: Buffer;
    try {
      bytes = await download(id, ref);
    } catch {
      return { ok: false, reason: 'download_failed' };
    }
    if (!bytes.length || bytes.length > maxBytesOf(kind)) return { ok: false, reason: 'download_failed' };
    const dir = join(this.o.viewDir, account);
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(join(dir, `${id}.${kind === 'image' ? (MIME_EXT[ref.mime] ?? 'jpg') : 'bin'}`), bytes, { mode: 0o600 });
    } catch {
      /* không đệm được vẫn trả nội dung */
    }
    return { ok: true, bytes, mime: ref.mime, kind };
  }

  /** Xoá tệp quá hạn ở cả ba nơi; trả số tệp đã xoá */
  async sweep(): Promise<number> {
    const now = this.now();
    return (await sweepDir(this.o.refsDir, now, REF_KEEP_MS)) + (await sweepDir(this.o.viewDir, now, VIEW_KEEP_MS)) + (await sweepDir(this.o.legacyDir, now, LEGACY_KEEP_MS));
  }

  /** Xoá toàn bộ ảnh và tham chiếu của một tài khoản (đăng xuất) */
  async dropAccount(account: string): Promise<void> {
    if (!ACCOUNT_RE.test(account)) return;
    for (const root of [this.o.refsDir, this.o.viewDir, this.o.legacyDir]) {
      const dir = join(root, account);
      for (const f of await readdir(dir).catch(() => [] as string[])) await unlink(join(dir, f)).catch(() => undefined);
    }
  }
}

async function sweepDir(root: string, now: number, keepMs: number): Promise<number> {
  let removed = 0;
  let accounts: string[];
  try {
    accounts = await readdir(root);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
  for (const acc of accounts) {
    const dir = join(root, acc);
    // Chỉ thư mục thật nằm trong thư mục gốc (không theo liên kết ra ngoài) và chỉ tệp thường
    if (!(await lstat(dir).catch(() => null))?.isDirectory()) continue;
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const st = await lstat(join(dir, f)).catch(() => null);
      if (st?.isFile() && now - st.mtimeMs > keepMs) {
        await unlink(join(dir, f)).catch(() => undefined);
        removed += 1;
      }
    }
  }
  return removed;
}
