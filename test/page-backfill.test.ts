// Kéo lịch sử khi thêm gian cầu nối: luồng danh sách → lịch sử → hàng chờ (fetch giả), lỗi từng hội thoại, cầu nối chưa hỗ trợ,
// và các lệnh API (chỉ Quản trị, không chạy trùng).
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
process.env.BRIDGE_SHOPEE_URL = 'https://shopee.example';
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { one, query } from '../src/db/index.js';
import { verifyBridge } from '../src/channels/bridge/signature.js';
import { processNextBackfill, runBackfill, type BackfillDeps } from '../src/worker/page-backfill.js';
import { channelRoutes } from '../src/server/api/channels.js';
import type { AppEnv } from '../src/server/auth-middleware.js';
import { HttpError } from '../src/server/util.js';
import type { InboundMessage } from '../src/inbox/types.js';

const ev = (conv: string, id: string, sender: string, at: number) => ({
  source: 'shopee', account: 'gian-1', conversation_id: conv, message_id: id, sender, text: `tin ${id}`, attachments: [], created_at: at, meta: { buyer_id: 'b1' },
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function harness(handler: (url: URL) => Response | Promise<Response>) {
  const queued: InboundMessage[] = [];
  const calls: { path: string; params: Record<string, string>; signedOk: boolean }[] = [];
  const sleeps: number[] = [];
  const deps: BackfillDeps = {
    fetchFn: (async (u: URL | string, init?: RequestInit) => {
      const url = new URL(String(u));
      const h = new Headers(init?.headers);
      calls.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), signedOk: verifyBridge(process.env.BRIDGE_SHOPEE_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, '') });
      return handler(url);
    }) as typeof fetch,
    queue: async (m) => void queued.push(m),
    sleep: async (ms) => void sleeps.push(ms),
  };
  return { deps, queued, calls, sleeps };
}

describe('kéo lịch sử một gian (runBackfill)', () => {
  it('hỏi danh sách rồi lịch sử từng hội thoại, ký GET trên chuỗi rỗng, ghi cả tin khách theo thứ tự cũ → mới với meta.backfill', async () => {
    const h = harness((url) => {
      if (url.pathname === '/internal/bot/conversations') return json({ ok: true, conversations: [{ conversation_id: 'c1', last_message_at: 1796300100 }, { conversation_id: 'c2', last_message_at: 1796300000 }] });
      // Cầu nối trả tin lệch thứ tự: bot phải sắp lại theo giờ
      const c = url.searchParams.get('conversation_id')!;
      return json({ events: [ev(c, `${c}-m3`, 'customer', 1796300300), ev(c, `${c}-m1`, 'customer', 1796300100), ev(c, `${c}-m2`, 'shop_staff', 1796300200)] });
    });
    const r = await runBackfill('shopee', 'gian-1', 7, h.deps);
    expect(r).toEqual({ status: 'done', conversations: 2, messages: 6, failed: 0, error: null });
    expect(h.calls.every((c) => c.signedOk)).toBe(true);
    expect(h.calls[0]).toMatchObject({ path: '/internal/bot/conversations', params: { source: 'shopee', account: 'gian-1', days: '7', limit: '200' } });
    expect(h.calls[1]).toMatchObject({ path: '/internal/bot/history', params: { source: 'shopee', account: 'gian-1', conversation_id: 'c1', limit: '50' } });
    expect(h.queued.map((m) => m.messageId)).toEqual(['c1-m1', 'c1-m2', 'c1-m3', 'c2-m1', 'c2-m2', 'c2-m3']);
    expect(h.queued.map((m) => m.sender).slice(0, 3)).toEqual(['customer', 'staff', 'customer']);
    expect(h.queued.every((m) => m.meta.backfill === true && m.meta.buyer_id === 'b1')).toBe(true);
    expect(h.queued[0]!.dedupeKey).toBe('bridge:shopee:gian-1:c1-m1');
    // Giãn trước mỗi lời gọi lịch sử
    expect(h.sleeps).toEqual([300, 300]);
  });

  it('một hội thoại lỗi (mạng, mã lỗi) vẫn kéo tiếp các hội thoại khác và ghi chú số lỗi', async () => {
    let n = 0;
    const h = harness((url) => {
      if (url.pathname === '/internal/bot/conversations') return json({ ok: true, conversations: [{ conversation_id: 'a' }, { conversation_id: 'b' }, { conversation_id: 'c' }] });
      n++;
      if (n === 1) throw new Error('mạng');
      if (n === 2) return json({ ok: false, error: 'rate_limited', retryable: true }, 200);
      return json({ events: [ev('c', 'c-1', 'customer', 1796300000)] });
    });
    const r = await runBackfill('shopee', 'gian-1', 7, h.deps);
    expect(r).toMatchObject({ status: 'done', conversations: 3, messages: 1, failed: 2 });
    expect(r.error).toContain('2 hội thoại');
  });

  it('mọi hội thoại đều lỗi thì việc thất bại; danh sách rỗng thì xong với 0 hội thoại', async () => {
    const bad = harness((url) => (url.pathname === '/internal/bot/conversations' ? json({ ok: true, conversations: [{ conversation_id: 'a' }] }) : json({}, 503)));
    expect(await runBackfill('shopee', 'gian-1', 7, bad.deps)).toMatchObject({ status: 'failed', conversations: 1, failed: 1 });
    const empty = harness(() => json({ ok: true, conversations: [] }));
    expect(await runBackfill('shopee', 'gian-1', 7, empty.deps)).toEqual({ status: 'done', conversations: 0, messages: 0, failed: 0, error: null });
  });

  it('cầu nối chưa có lệnh /conversations (404) thì thất bại với lý do rõ, không hỏi lịch sử', async () => {
    const h = harness(() => new Response('not found', { status: 404 }));
    const r = await runBackfill('shopee', 'gian-1', 7, h.deps);
    expect(r.status).toBe('failed');
    expect(r.error).toContain('chưa hỗ trợ');
    expect(h.calls).toHaveLength(1);
    expect(h.queued).toHaveLength(0);
  });

  it('gian chưa bật ở cầu nối, sai chữ ký, mạng đứt: lý do tiếng Việt', async () => {
    expect((await runBackfill('shopee', 'gian-1', 7, harness(() => json({ ok: false, error: 'account_not_enabled', retryable: false })).deps)).error).toContain('BOT_BRIDGE_ACCOUNTS');
    expect((await runBackfill('shopee', 'gian-1', 7, harness(() => json({ ok: false }, 401)).deps)).error).toContain('chữ ký');
    expect((await runBackfill('shopee', 'gian-1', 7, harness(() => { throw new Error('x'); }).deps)).error).toContain('Không gọi được cầu nối');
  });

  it('nguồn chưa bật kéo lịch sử (TikTok Shop, Zalo) thì thất bại ngay, không gọi cầu nối', async () => {
    const h = harness(() => json({}));
    expect(await runBackfill('tiktok_shop', 'x', 7, h.deps)).toMatchObject({ status: 'failed', error: 'Kênh này chưa hỗ trợ kéo lịch sử' });
    expect(h.calls).toHaveLength(0);
  });
});

describe('vòng nhận việc (processNextBackfill)', () => {
  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
  });

  it('không có việc thì trả false; có việc thì chạy và ghi kết quả vào bảng việc', async () => {
    const h = harness((url) => (url.pathname === '/internal/bot/conversations' ? json({ ok: true, conversations: [{ conversation_id: 'c1' }] }) : json({ events: [ev('c1', 'm1', 'customer', 1796300000)] })));
    vi.mocked(one).mockResolvedValueOnce(null);
    expect(await processNextBackfill(h.deps)).toBe(false);
    vi.mocked(one).mockResolvedValueOnce({ id: 9, page_id: 3, days: 7, status: 'running', channel_kind: 'shopee', platform: 'shopee', account: 'gian-1' } as never);
    expect(await processNextBackfill(h.deps)).toBe(true);
    const [sql, params] = vi.mocked(query).mock.calls.at(-1)!;
    expect(sql).toContain('UPDATE page_backfills');
    expect(params).toEqual([9, 'done', 1, 1, 0, null]);
  });

  it('gian đã bị xoá hoặc không phải gian cầu nối: việc thất bại, không gọi cầu nối', async () => {
    const h = harness(() => json({}));
    vi.mocked(one).mockResolvedValueOnce({ id: 4, page_id: 3, days: 7, status: 'running', channel_kind: 'pancake', platform: 'facebook', account: null } as never);
    await processNextBackfill(h.deps);
    expect(vi.mocked(query).mock.calls.at(-1)![1]).toEqual([4, 'failed', 0, 0, 0, 'Không tìm thấy gian hoặc gian không phải gian cầu nối']);
    expect(h.calls).toHaveLength(0);
  });
});

describe('API kéo lịch sử', () => {
  const appAs = (role: string) => {
    const app = new Hono<AppEnv>();
    app.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
    app.use('*', async (c, next) => {
      c.set('user', { id: 1, username: 'u', display_name: 'U', role } as never);
      await next();
    });
    app.route('/channels', channelRoutes);
    return app;
  };
  const post = (app: Hono<AppEnv>, path: string, body?: unknown) =>
    app.request(`/channels${path}`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { 'Content-Type': 'application/json' } });
  const job = { id: 1, page_id: 5, days: 7, status: 'queued', conversations: 0, messages: 0, failed_conversations: 0, error: null, created_at: 'x', finished_at: null };

  beforeEach(() => {
    vi.mocked(one).mockReset();
    vi.mocked(query).mockReset().mockResolvedValue([] as never);
  });

  it('người không phải Quản trị: 403 cho cả bấm kéo và xem trạng thái, không chạm DB', async () => {
    for (const role of ['agent', 'lead', 'manager']) {
      const app = appAs(role);
      expect((await post(app, '/pages/5/backfill', { days: 7 })).status).toBe(403);
      expect((await app.request('/channels/pages/5/backfill')).status).toBe(403);
      expect((await app.request('/channels/backfills')).status).toBe(403);
    }
    expect(query).not.toHaveBeenCalled();
    expect(one).not.toHaveBeenCalled();
  });

  it('Quản trị bấm kéo: mặc định 7 ngày (kể cả khi không gửi thân), xếp một việc', async () => {
    vi.mocked(one).mockResolvedValueOnce({ id: 5, channel_kind: 'shopee', platform: 'shopee' } as never);
    vi.mocked(query).mockResolvedValueOnce([job] as never);
    const res = await post(appAs('admin'), '/pages/5/backfill');
    expect(res.status).toBe(200);
    const insert = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('INSERT INTO page_backfills'))!;
    expect(insert[1]).toEqual([5, 7, 1]);
    expect(((await res.json()) as { job: { status: string } }).job.status).toBe('queued');
  });

  it('gian đang có việc chờ hoặc chạy: 409, không tạo việc thứ hai', async () => {
    vi.mocked(one).mockResolvedValueOnce({ id: 5, channel_kind: 'shopee', platform: 'shopee' } as never);
    vi.mocked(query).mockResolvedValueOnce([] as never); // ON CONFLICT DO NOTHING không trả dòng
    const res = await post(appAs('admin'), '/pages/5/backfill', { days: 14 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('đang kéo');
  });

  it('số ngày ngoài 1..30: 400; gian không có: 404; kênh chưa hỗ trợ: 400', async () => {
    const app = appAs('admin');
    for (const days of [0, 31, 'abc', 1.5]) expect((await post(app, '/pages/5/backfill', { days })).status).toBe(400);
    vi.mocked(one).mockResolvedValueOnce(null);
    expect((await post(app, '/pages/5/backfill', { days: 7 })).status).toBe(404);
    vi.mocked(one).mockResolvedValueOnce({ id: 5, channel_kind: 'pancake', platform: 'facebook' } as never);
    expect((await post(app, '/pages/5/backfill', { days: 7 })).status).toBe(400);
    vi.mocked(one).mockResolvedValueOnce({ id: 6, channel_kind: 'tiktok', platform: 'tiktok_shop' } as never);
    expect((await post(app, '/pages/6/backfill', { days: 7 })).status).toBe(400);
  });

  it('thêm gian Shopee xong thì tự xếp việc kéo 7 ngày; gian Zalo thì không', async () => {
    const app = appAs('admin');
    vi.mocked(one).mockResolvedValue({ id: 11 } as never);
    vi.mocked(query).mockResolvedValue([job] as never);
    const res = await post(app, '/bridge-pages', { source: 'shopee', account: 'gian-1', name: 'Gian 1' });
    expect(await res.json()).toMatchObject({ ok: true, id: 11, backfill: true });
    const insert = vi.mocked(query).mock.calls.find(([sql]) => String(sql).includes('INSERT INTO page_backfills'))!;
    expect(insert[1]).toEqual([11, 7, 1]);
    vi.mocked(query).mockClear();
    const zalo = await post(app, '/bridge-pages', { source: 'zalo_oa', account: 'oa_x', name: 'OA X' });
    expect(await zalo.json()).toMatchObject({ ok: true, backfill: false });
    expect(vi.mocked(query).mock.calls.some(([sql]) => String(sql).includes('page_backfills'))).toBe(false);
  });

  it('xếp việc lỗi không làm hỏng việc thêm gian', async () => {
    vi.mocked(one).mockResolvedValue({ id: 12 } as never);
    vi.mocked(query).mockImplementation((async (sql: string) => {
      if (sql.includes('page_backfills')) throw new Error('db');
      return [];
    }) as never);
    const res = await post(appAs('admin'), '/bridge-pages', { source: 'shopee', account: 'gian-2', name: 'Gian 2' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, backfill: false });
  });
});
