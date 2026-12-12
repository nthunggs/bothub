// Đồng bộ tin phía shop Shopee qua lịch sử cầu nối: chỉ ghi tin nhân viên/bot, ký đúng, lỗi một hội thoại không làm hỏng cả vòng.
import { describe, expect, it } from 'vitest';
process.env.BRIDGE_SHOPEE_URL = 'https://shopee.example';
process.env.BRIDGE_SHOPEE_SECRET = 'test-shopee-bridge-secret-0123456789';
const { syncBridgeHistory, syncOnOpen } = await import('../src/worker/bridge-history-sync.js');
const { verifyBridge } = await import('../src/channels/bridge/signature.js');
import type { InboundMessage } from '../src/inbox/types.js';

const ev = (id: string, sender: string, text: string) => ({
  source: 'shopee', account: 'gymplaza-viet-nam', conversation_id: 'c1', message_id: id, sender, text, attachments: [], created_at: 1796300000, meta: {},
});

describe('đồng bộ lịch sử cầu nối Shopee', () => {
  it('ghi tin nhân viên và tin bot, bỏ tin khách; gọi GET có chữ ký trên chuỗi rỗng', async () => {
    const queued: InboundMessage[] = [];
    const windows: { minutes: number; max: number }[] = [];
    const calls: { url: string; ok: boolean }[] = [];
    const fetchFn = (async (u: URL | string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      calls.push({ url: String(u), ok: verifyBridge(process.env.BRIDGE_SHOPEE_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, '') });
      return new Response(JSON.stringify({ events: [ev('m1', 'customer', 'shop ơi'), ev('m2', 'shop_staff', 'Dạ còn hàng ạ'), ev('m3', 'bot', 'Chào bạn')] }), { status: 200 });
    }) as typeof fetch;
    const r = await syncBridgeHistory('shopee', 'shopee', {
      fetchFn,
      queue: async (m) => void queued.push(m),
      activeConversations: async (_ch, w) => { windows.push(w); return [{ account: 'gymplaza-viet-nam', conversation: 'c1' }]; },
    });
    expect(r).toEqual({ conversations: 1, queued: 2, failed: 0 });
    expect(windows).toEqual([{ minutes: 1440, max: 150 }]);
    expect(queued.map((m) => [m.messageId, m.sender])).toEqual([['m2', 'staff'], ['m3', 'bot']]);
    expect(queued[0]!.dedupeKey).toBe('bridge:shopee:gymplaza-viet-nam:m2');
    expect(calls[0]!.ok).toBe(true);
    const u = new URL(calls[0]!.url);
    expect(u.pathname).toBe('/internal/bot/history');
    expect(Object.fromEntries(u.searchParams)).toEqual({ source: 'shopee', account: 'gymplaza-viet-nam', conversation_id: 'c1', limit: '20' });
  });

  it('một hội thoại lỗi (mạng, mã lỗi) vẫn chạy tiếp các hội thoại khác', async () => {
    const queued: InboundMessage[] = [];
    let n = 0;
    const fetchFn = (async () => {
      n++;
      if (n === 1) throw new Error('mạng');
      if (n === 2) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({ events: [ev('m9', 'shop_staff', 'ok')] }), { status: 200 });
    }) as typeof fetch;
    const r = await syncBridgeHistory('shopee', 'shopee', {
      fetchFn,
      queue: async (m) => void queued.push(m),
      activeConversations: async () => [1, 2, 3].map((i) => ({ account: 'a', conversation: `c${i}` })),
    });
    expect(r).toEqual({ conversations: 3, queued: 1, failed: 2 });
  });

  it('mở hội thoại Shopee thì hỏi lịch sử ngay, mỗi hội thoại tối đa một lần mỗi 20 giây; kênh khác bỏ qua', async () => {
    let calls = 0;
    const deps = {
      fetchFn: (async () => { calls++; return new Response(JSON.stringify({ events: [ev('s1', 'shop_staff', 'ok')] }), { status: 200 }); }) as typeof fetch,
      queue: async () => undefined,
    };
    const conv = { channel_kind: 'shopee', account: 'gymplaza-viet-nam', external_id: 'old-1' };
    expect(await syncOnOpen(conv, 1_000_000, deps)).toBe(1);
    expect(syncOnOpen(conv, 1_010_000, deps)).toBeNull();
    expect(await syncOnOpen(conv, 1_021_000, deps)).toBe(1);
    expect(syncOnOpen({ channel_kind: 'meta', account: 'x', external_id: 'y' }, 1_100_000, deps)).toBeNull();
    expect(calls).toBe(2);
  });
});
