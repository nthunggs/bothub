// Nhận sự kiện tin nhắn của app Lark (Event Subscription, HTTP callback): POST /api/lark/events. Công khai (Lark gọi vào), tự xác thực bằng
// Verification Token trong thân sự kiện; Encrypt Key (nếu đặt ở Lark) thì giải mã trước. Chưa đặt LARK_EVENT_VERIFICATION_TOKEN thì đường này tắt (404).
// Phải trả lời Lark trong 3 giây nên trả ngay, việc dịch và gửi chạy nền; Lark gửi lại sự kiện thì chặn trùng ở handleLarkMessage.
import { Hono } from 'hono';
import { env } from '../config.js';
import { classifyCallback, decryptLarkPayload, parseMessageEvent, safeEqual } from '../inbox/lark-forward/events.js';
import { defaultReplyDeps, handleLarkMessage, type ReplyDeps } from '../inbox/lark-forward/reply.js';
import { log } from './logger.js';

const MAX_BODY = 256_000;

export interface LarkEventOptions {
  deps?: ReplyDeps;
  /** Chạy việc nền; test đặt để đợi xong */
  background?: (job: Promise<unknown>) => void;
}

export function larkEventRoutes(opts: LarkEventOptions = {}): Hono {
  const deps = opts.deps ?? defaultReplyDeps;
  const background = opts.background ?? ((job: Promise<unknown>) => void job.catch(() => undefined));
  const app = new Hono();

  app.post('/', async (c) => {
    const { LARK_EVENT_VERIFICATION_TOKEN: token, LARK_EVENT_ENCRYPT_KEY: encryptKey } = env();
    if (!token) return c.notFound();
    const raw = await c.req.text();
    if (raw.length > MAX_BODY) return c.json({ ok: false }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
      const enc = (body as { encrypt?: unknown } | null)?.encrypt;
      if (typeof enc === 'string') {
        if (!encryptKey) return c.json({ ok: false }, 400);
        body = decryptLarkPayload(enc, encryptKey);
      }
    } catch {
      return c.json({ ok: false }, 400);
    }
    const cb = classifyCallback(body);
    if (cb.kind === 'unknown') return c.json({ ok: false }, 400);
    if (!safeEqual(cb.token, token)) return c.json({ ok: false }, 401);
    if (cb.kind === 'verification') return c.json({ challenge: cb.challenge });

    const msg = parseMessageEvent(cb);
    if (msg) {
      background(handleLarkMessage(msg, deps).catch((e: unknown) => {
        // Chỉ ghi tên lỗi; không ghi nội dung tin
        log.error({ err: (e as Error).name }, 'Xử lý tin Lark lỗi');
      }));
    }
    return c.json({ ok: true });
  });
  return app;
}
