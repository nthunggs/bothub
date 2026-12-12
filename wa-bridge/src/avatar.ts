// Ảnh đại diện khách: hỏi WhatsApp tối đa một lần mỗi ngày cho mỗi khách (WhatsApp khoá số hỏi dồn dập), các lần khác trả kết quả đã nhớ.
// Địa chỉ ảnh là link CDN của WhatsApp có hạn; botHub chỉ lưu địa chỉ, không lưu ảnh. Khách tắt ảnh riêng tư thì kết quả là "không có", cũng nhớ một ngày.
// Nhớ cả trên đĩa (khởi động lại không hỏi lại ngay) và giãn cách giữa hai lần hỏi để không bắn dồn khi nhiều khách mới nhắn cùng lúc.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const AVATAR_TTL_MS = 24 * 3600_000;
export const AVATAR_GAP_MS = 2000;
/** Sau lỗi tạm thì hỏi lại sau chừng này */
export const AVATAR_RETRY_MS = 10 * 60_000;
const MAX_ENTRIES = 5000;

interface Entry {
  at: number;
  url: string | null;
}

export interface AvatarResult {
  url: string | null;
  /** true = vừa hỏi WhatsApp lần này; false = lấy từ kết quả đã nhớ */
  fresh: boolean;
}

export interface AvatarOptions {
  /** Tệp lưu kết quả đã nhớ; null = chỉ nhớ trong bộ nhớ */
  file: string | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class AvatarLookup {
  private entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<AvatarResult>>();
  private gate: Promise<unknown> = Promise.resolve();
  private lastCallAt = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: AvatarOptions) {
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async load(): Promise<void> {
    if (!this.o.file) return;
    try {
      const raw = JSON.parse(await readFile(this.o.file, 'utf8')) as Record<string, Entry>;
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v.at === 'number' && (v.url === null || typeof v.url === 'string')) this.entries.set(k, v);
      }
    } catch {
      /* chưa có tệp hoặc hỏng: bắt đầu trống */
    }
  }

  /** Kết quả đã nhớ còn trong hạn một ngày thì dùng, không thì hỏi (qua `ask`) rồi nhớ. `ask` trả null/undefined = khách không có ảnh (nhớ một ngày); ném lỗi = lỗi tạm (không nhớ). */
  lookup(key: string, ask: () => Promise<string | null | undefined>): Promise<AvatarResult> {
    const cached = this.entries.get(key);
    if (cached && this.now() - cached.at < AVATAR_TTL_MS) return Promise.resolve({ url: cached.url, fresh: false });
    let task = this.inflight.get(key);
    if (!task) {
      task = this.run(key, ask).finally(() => this.inflight.delete(key));
      this.inflight.set(key, task);
    }
    return task;
  }

  /** Địa chỉ đã nhớ (kể cả quá hạn), không hỏi gì */
  peek(key: string): string | null {
    return this.entries.get(key)?.url ?? null;
  }

  private run(key: string, ask: () => Promise<string | null | undefined>): Promise<AvatarResult> {
    // Hỏi lần lượt, cách nhau AVATAR_GAP_MS
    const job = this.gate.then(async () => {
      const wait = this.lastCallAt + AVATAR_GAP_MS - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastCallAt = this.now();
      let url: string | null;
      try {
        url = (await ask()) ?? null;
      } catch {
        // Lỗi tạm (mất mạng, hết giờ): giữ kết quả cũ (nếu có) và chỉ hỏi lại sau 10 phút, không phải sau một ngày
        const old = this.entries.get(key)?.url ?? null;
        this.entries.set(key, { at: this.now() - AVATAR_TTL_MS + AVATAR_RETRY_MS, url: old });
        return { url: old, fresh: false };
      }
      this.entries.set(key, { at: this.now(), url });
      this.prune();
      this.scheduleSave();
      return { url, fresh: true };
    });
    this.gate = job.catch(() => undefined);
    return job;
  }

  private prune(): void {
    if (this.entries.size <= MAX_ENTRIES) return;
    const sorted = [...this.entries].sort((a, b) => a[1].at - b[1].at);
    for (const [k] of sorted.slice(0, this.entries.size - MAX_ENTRIES)) this.entries.delete(k);
  }

  private scheduleSave(): void {
    if (!this.o.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save().catch(() => undefined);
    }, 5000);
    this.saveTimer.unref();
  }

  async save(): Promise<void> {
    const file = this.o.file;
    if (!file) return;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(this.entries)), { mode: 0o600 });
    await rename(tmp, file);
  }
}
