// Đẩy sự kiện về botHub (POST /hooks/whatsapp_qr, có chữ ký). Lỗi mạng hoặc 5xx (botHub đang cài lại) thì giữ trong hàng đợi
// bộ nhớ và thử lại tăng dần tới 10 phút; 4xx là sự kiện sai, bỏ. Không ghi nội dung tin hay số điện thoại ra log.
import { signedHeaders } from './security.js';

export interface BotClientOptions {
  botUrl: string;
  secret: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log: (event: string, data?: Record<string, unknown>) => void;
}

const MAX_QUEUE = 500;
const MAX_AGE_MS = 10 * 60_000;
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 20_000, 30_000];

interface Item { body: string; at: number }

export class BotClient {
  private queue: Item[] = [];
  private running = false;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: BotClientOptions) {
    this.fetchFn = o.fetchFn ?? fetch;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  pending(): number {
    return this.queue.length;
  }

  /** Xếp sự kiện vào hàng đợi (gửi theo thứ tự). Trả false khi hàng đợi đầy (sự kiện bị bỏ). */
  send(payload: unknown): boolean {
    if (this.queue.length >= MAX_QUEUE) {
      this.o.log('queue_full');
      return false;
    }
    this.queue.push({ body: JSON.stringify(payload), at: Date.now() });
    void this.drain();
    return true;
  }

  private async post(body: string): Promise<'ok' | 'retry' | 'drop'> {
    try {
      const res = await this.fetchFn(new URL('/hooks/whatsapp_qr', this.o.botUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...signedHeaders(this.o.secret, body) },
        body,
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
      });
      await res.body?.cancel().catch(() => undefined);
      if (res.ok) return 'ok';
      return res.status >= 500 || res.status === 404 ? 'retry' : 'drop';
    } catch {
      return 'retry';
    }
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      let attempt = 0;
      while (this.queue.length) {
        const item = this.queue[0]!;
        if (Date.now() - item.at > MAX_AGE_MS) {
          this.queue.shift();
          this.o.log('event_expired');
          continue;
        }
        const r = await this.post(item.body);
        if (r === 'retry') {
          await this.sleep(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!);
          attempt += 1;
          continue;
        }
        if (r === 'drop') this.o.log('event_rejected');
        this.queue.shift();
        attempt = 0;
      }
    } finally {
      this.running = false;
    }
  }
}
