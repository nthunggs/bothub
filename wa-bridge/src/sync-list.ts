// Danh sách người được đồng bộ của từng số WhatsApp (chỉ chữ số, mã hoá như dữ liệu phiên, nằm ở /data/sync-lists/<tài khoản>.enc).
// Danh sách TRỐNG = đồng bộ mọi người. Có số = chỉ tin 1-1 của những số đó đi tiếp sang botHub; tin người khác bị bỏ ngay tại cầu nối
// (không lưu, không log số hay nội dung, không hỏi ảnh đại diện, không tải ảnh). Mã ẩn danh (LID) chưa đối chiếu được ra số thì coi là ngoài danh sách.
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ACCOUNT_RE } from './auth-store.js';
import { decrypt, encrypt } from './security.js';

export const SYNC_LIST_MAX = 200;
/** Số điện thoại quốc tế chỉ chữ số (7–15 số, không bắt đầu bằng 0); null nếu không hợp lệ. Chấp nhận "+", khoảng trắng, "00" đầu. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  return /^[1-9]\d{6,14}$/.test(d) ? d : null;
}

/** Mã hội thoại botHub dạng "m:<số>" → số; mã ẩn danh hay dạng khác → null */
export const phoneOfConversation = (conversationId: string): string | null => /^m:(\d{5,20})$/.exec(conversationId)?.[1] ?? null;

export class SyncList {
  private readonly lists = new Map<string, Set<string>>();
  private readonly dropped = new Map<string, number>();

  constructor(private readonly dir: string, private readonly master: string, private readonly log: (event: string) => void = () => undefined) {}

  private file(account: string): string {
    if (!ACCOUNT_RE.test(account)) throw new Error('Tên tài khoản không hợp lệ');
    return join(this.dir, `${account}.enc`);
  }

  /** Đọc mọi danh sách đã lưu. Tệp hỏng thì chặn hết tin của số đó (an toàn hơn là đồng bộ mọi người) và ghi log. */
  async loadAll(): Promise<void> {
    let files: string[];
    try {
      files = await readdir(this.dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    for (const f of files) {
      const account = f.endsWith('.enc') ? f.slice(0, -4) : '';
      if (!ACCOUNT_RE.test(account)) continue;
      try {
        const parsed = JSON.parse(decrypt(this.master, await readFile(join(this.dir, f), 'utf8'))) as { phones?: unknown };
        const phones = Array.isArray(parsed.phones) ? parsed.phones.filter((p): p is string => typeof p === 'string' && normalizePhone(p) === p) : [];
        this.lists.set(account, new Set(phones));
      } catch {
        this.lists.set(account, new Set(['0']));
        this.log('sync_list_corrupt');
      }
    }
  }

  phones(account: string): string[] {
    return [...(this.lists.get(account) ?? [])].filter((p) => p !== '0');
  }

  count(account: string): number {
    return this.lists.get(account)?.size ?? 0;
  }

  async set(account: string, phones: string[]): Promise<number> {
    const next = new Set<string>();
    for (const p of phones) {
      const n = normalizePhone(p);
      if (n) next.add(n);
    }
    if (next.size > SYNC_LIST_MAX) throw new Error('too_many');
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = this.file(account);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, encrypt(this.master, JSON.stringify({ phones: [...next] })), { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, file);
    this.lists.set(account, next);
    return next.size;
  }

  /** Tin của hội thoại này có được đồng bộ không (danh sách trống = có) */
  allows(account: string, conversationId: string): boolean {
    const set = this.lists.get(account);
    if (!set || set.size === 0) return true;
    const phone = phoneOfConversation(conversationId);
    return phone !== null && set.has(phone);
  }

  noteDropped(account: string): void {
    this.dropped.set(account, (this.dropped.get(account) ?? 0) + 1);
  }

  droppedCount(account: string): number {
    return this.dropped.get(account) ?? 0;
  }
}
