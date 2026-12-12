// Kéo tin cũ của MỘT người theo yêu cầu (Baileys fetchMessageHistory → điện thoại trả về qua sự kiện messaging-history.set loại on-demand).
// Mỗi lần hỏi tối đa 50 tin, lặp có giãn cách tới khi hết hoặc chạm trần; một lúc một lượt; tối đa N lượt mỗi giờ; không thấy trả lời sau hạn chờ thì dừng.
// Chỉ giữ tin của đúng người được hỏi (tin người khác trong cùng gói bị bỏ). Không ghi số điện thoại hay nội dung ra log.
import type { WAMessage } from 'baileys';
import type { InboundEvent } from './message-map.js';
import { num } from './message-map.js';

export const PULL_BATCH = 50;

export interface Anchor { id: string; fromMe: boolean; tsMs: number }
export type PullEnd = 'cap' | 'since' | 'exhausted' | 'empty' | 'no_reply' | 'timeout' | 'error';

export interface PullStatus {
  state: 'idle' | 'running' | 'done';
  conversation_id: string | null;
  count: number;
  oldest_at: number | null;
  newest_at: number | null;
  ended: PullEnd | null;
  started_at: number | null;
}

export interface PullIo {
  /** Hỏi điện thoại: tối đa `count` tin cũ hơn mốc, trong cuộc chat `jid` */
  request: (jid: string, count: number, anchor: Anchor) => Promise<unknown>;
  /** Các JID có thể là cuộc chat của người này (mã ẩn danh trước nếu đã biết, rồi số điện thoại) */
  jidsOf: (conversationId: string) => Promise<string[]>;
  /** Đổi tin sang sự kiện cho botHub (đã gắn backfill, mã hội thoại = conversationId, ảnh chỉ lưu tham chiếu) */
  toEvents: (messages: WAMessage[], conversationId: string) => Promise<InboundEvent[]>;
  emit: (events: InboundEvent[]) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface PullOptions {
  /** Tối đa số lượt kéo mỗi giờ mỗi phiên */
  perHour: number;
  /** Chờ điện thoại trả lời mỗi lần hỏi */
  replyTimeoutMs: number;
  minGapMs: number;
  maxGapMs: number;
  random: () => number;
}

export const defaultPullOptions = (): PullOptions => ({ perHour: 5, replyTimeoutMs: 60_000, minGapMs: 3000, maxGapMs: 6000, random: Math.random });

const bare = (jid: string): string => jid.replace(/:\d+(?=@)/, '');

export class HistoryPuller {
  private status: PullStatus = { state: 'idle', conversation_id: null, count: 0, oldest_at: null, newest_at: null, ended: null, started_at: null };
  private started: number[] = [];
  private inbox: WAMessage[][] = [];
  private wake: (() => void) | null = null;
  private runPromise: Promise<void> | null = null;
  private readonly o: PullOptions;

  constructor(private readonly io: PullIo, o: Partial<PullOptions> = {}) {
    this.o = { ...defaultPullOptions(), ...o };
  }

  current(): PullStatus {
    return { ...this.status };
  }

  /** Chờ lượt đang chạy xong (dùng trong test) */
  idle(): Promise<void> {
    return this.runPromise ?? Promise.resolve();
  }

  /** Điện thoại trả một gói lịch sử: chỉ nhận khi đang có lượt kéo */
  feed(messages: WAMessage[]): void {
    if (this.status.state !== 'running') return;
    this.inbox.push(messages);
    this.wake?.();
  }

  start(conversationId: string, anchor: Anchor | null, max: number, sinceMs: number | null = null): { ok: true } | { ok: false; error: 'busy' | 'rate_limited' } {
    const now = (this.io.now ?? Date.now)();
    if (this.status.state === 'running') return { ok: false, error: 'busy' };
    this.started = this.started.filter((t) => now - t < 3_600_000);
    if (this.started.length >= this.o.perHour) return { ok: false, error: 'rate_limited' };
    this.started.push(now);
    this.inbox = [];
    this.status = { state: 'running', conversation_id: conversationId, count: 0, oldest_at: null, newest_at: null, ended: null, started_at: now };
    this.runPromise = this.run(conversationId, anchor, Math.max(1, max), sinceMs).catch(() => this.finish('error')).finally(() => { this.runPromise = null; });
    return { ok: true };
  }

  private finish(ended: PullEnd): void {
    this.status = { ...this.status, state: 'done', ended };
    this.io.log('history_pull_end', { ended, count: this.status.count });
  }

  private waitBatch(): Promise<WAMessage[] | null> {
    if (this.inbox.length) return Promise.resolve(this.inbox.shift()!);
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.wake = null; resolve(null); }, this.o.replyTimeoutMs);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve(this.inbox.shift() ?? null);
      };
    });
  }

  private async run(conversationId: string, first: Anchor | null, max: number, sinceMs: number | null): Promise<void> {
    const now = this.io.now ?? Date.now;
    const sleep = this.io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const jids = await this.io.jidsOf(conversationId);
    if (!jids.length) return this.finish('error');
    const mine = new Set(jids.map(bare));
    const seen = new Set<string>();
    let jidIdx = 0;
    // Chưa có mốc thật: dùng thời điểm hiện tại và một mã tin giả để hỏi "tin cũ hơn lúc này"
    let anchor: Anchor = first ?? { id: `3EB0${Math.floor(this.o.random() * 0xffffffff).toString(16).toUpperCase().padStart(8, '0')}`, fromMe: false, tsMs: now() };
    this.io.log('history_pull_start', { anchored: first !== null, max });
    for (;;) {
      const want = Math.min(PULL_BATCH, max - this.status.count);
      await this.io.request(jids[jidIdx]!, want, anchor);
      const batch = await this.waitBatch();
      const inBatch = (batch ?? []).filter((m) => {
        const id = m.key?.id;
        if (!id || seen.has(id)) return false;
        const jid = m.key.remoteJid ? bare(m.key.remoteJid) : '';
        const alt = m.key.remoteJidAlt ? bare(m.key.remoteJidAlt) : '';
        return mine.has(jid) || mine.has(alt);
      });
      // Tin cũ hơn mốc ngày bị bỏ (không lưu); gặp tin cũ hơn mốc nghĩa là đã tới giới hạn, dừng sau khi nhận phần còn lại
      const tooOld = (m: WAMessage): boolean => { const t = num(m.messageTimestamp); return sinceMs !== null && Number.isFinite(t) && t > 0 && t * 1000 < sinceMs; };
      const reachedSince = inBatch.some(tooOld);
      const fresh = inBatch.filter((m) => !tooOld(m));
      if (!fresh.length && reachedSince) return this.finish('since');
      if (!fresh.length) {
        // Chưa được tin nào: thử cuộc chat cùng người dưới mã còn lại (số điện thoại ↔ mã ẩn danh) trước khi kết luận
        if (this.status.count === 0 && jidIdx + 1 < jids.length) {
          jidIdx += 1;
          continue;
        }
        return this.finish(batch === null ? (this.status.count ? 'timeout' : 'no_reply') : this.status.count ? 'exhausted' : 'empty');
      }
      for (const m of fresh) seen.add(m.key.id!);
      this.io.emit(await this.io.toEvents(fresh, conversationId));
      const times = fresh.map((m) => num(m.messageTimestamp)).filter((t) => Number.isFinite(t) && t > 0);
      const oldest = fresh.reduce((a, b) => (num(b.messageTimestamp) < num(a.messageTimestamp) ? b : a));
      this.status = {
        ...this.status,
        count: this.status.count + fresh.length,
        oldest_at: times.length ? Math.min(...times, this.status.oldest_at ?? Infinity) : this.status.oldest_at,
        newest_at: times.length ? Math.max(...times, this.status.newest_at ?? 0) : this.status.newest_at,
      };
      if (reachedSince) return this.finish('since');
      if (this.status.count >= max) return this.finish('cap');
      const ts = num(oldest.messageTimestamp);
      anchor = { id: oldest.key.id!, fromMe: oldest.key.fromMe === true, tsMs: Number.isFinite(ts) && ts > 0 ? ts * 1000 : anchor.tsMs };
      await sleep(this.o.minGapMs + Math.floor(this.o.random() * (this.o.maxGapMs - this.o.minGapMs)));
    }
  }
}
