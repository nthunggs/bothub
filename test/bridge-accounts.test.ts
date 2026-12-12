// Danh sách gian app nguồn cho hộp "Thêm gian": giữ đúng trường hợp đồng, ký GET, lỗi hoặc 404 thì null, lưu tạm 1 phút.
import { beforeEach, describe, expect, it } from 'vitest';
process.env.BRIDGE_TIKTOK_URL = 'https://tiktok.example';
process.env.BRIDGE_TIKTOK_SECRET = 'test-tiktok-bridge-secret-0123456789';
const { clearBridgeAccountsCache, fetchBridgeAccounts, sanitizeAccounts } = await import('../src/channels/bridge/accounts.js');
const { verifyBridge } = await import('../src/channels/bridge/signature.js');

describe('danh sách gian từ app nguồn', () => {
  beforeEach(() => clearBridgeAccountsCache());

  it('chỉ giữ trường hợp đồng, bỏ bí danh sai và trùng, tên rỗng thì dùng bí danh', () => {
    expect(sanitizeAccounts({ ok: true, accounts: [
      { account: 'fit-life', name: 'FitLife', bot_enabled: true, chat_ready: false, token: 'x', logo: 'https://p16-sign.tiktokcdn.com/logo.jpg' },
      { account: 'fit-life', name: 'trùng' },
      { account: 'sai bí danh', name: 'x' },
      { account: 'nutri-hn', name: '  ', logo: 'https://evil.example/a.jpg' },
    ] })).toEqual([
      { account: 'fit-life', name: 'FitLife', bot_enabled: true, chat_ready: false, logo: 'https://p16-sign.tiktokcdn.com/logo.jpg' },
      { account: 'nutri-hn', name: 'nutri-hn', bot_enabled: false, chat_ready: true, logo: null },
    ]);
    expect(sanitizeAccounts({ ok: false })).toBeNull();
    expect(sanitizeAccounts(null)).toBeNull();
  });

  it('gọi GET có chữ ký, nguồn bình luận đổi thành tiktok; 404 thì null; lưu tạm 1 phút', async () => {
    const calls: { url: string; ok: boolean }[] = [];
    const ok = (async (u: URL | string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      calls.push({ url: String(u), ok: verifyBridge(process.env.BRIDGE_TIKTOK_SECRET!, h.get('x-bot-timestamp') ?? undefined, h.get('x-bot-signature') ?? undefined, '') });
      return new Response(JSON.stringify({ ok: true, accounts: [{ account: 'fit-life', name: 'FitLife', bot_enabled: true, chat_ready: false }] }), { status: 200 });
    }) as typeof fetch;
    expect(await fetchBridgeAccounts('tiktok_comment', ok, 1_000)).toHaveLength(1);
    expect(new URL(calls[0]!.url).pathname).toBe('/internal/bot/accounts');
    expect(new URL(calls[0]!.url).searchParams.get('source')).toBe('tiktok');
    expect(calls[0]!.ok).toBe(true);
    await fetchBridgeAccounts('tiktok_comment', ok, 30_000);
    expect(calls).toHaveLength(1);
    const notFound = (async () => new Response('', { status: 404 })) as typeof fetch;
    expect(await fetchBridgeAccounts('tiktok_shop', notFound, 1_000)).toBeNull();
    const down = (async () => { throw new Error('mạng'); }) as typeof fetch;
    expect(await fetchBridgeAccounts('tiktok_comment', down, 70_000)).toBeNull();
  });
});

describe('điền logo gian từ app nguồn', async () => {
  const { syncBridgeLogos } = await import('../src/worker/bridge-logos.js');
  it('chỉ điền gian chưa có logo khớp bí danh; nguồn chưa có lệnh thì bỏ qua', async () => {
    const set: [number, string][] = [];
    const n = await syncBridgeLogos({
      missing: async () => [
        { id: 1, platform: 'tiktok_shop', external_id: 'fit-life' },
        { id: 2, platform: 'tiktok_shop', external_id: 'nutri-hn' },
        { id: 3, platform: 'shopee', external_id: 'bronson' },
        { id: 4, platform: 'facebook', external_id: 'x' },
      ],
      accounts: async (s) => (s === 'tiktok_shop'
        ? [{ account: 'fit-life', name: 'FitLife', bot_enabled: true, chat_ready: false, logo: 'https://p16.tiktokcdn.com/a.jpg' }, { account: 'nutri-hn', name: 'Now', bot_enabled: true, chat_ready: false, logo: null }]
        : null),
      setLogo: async (id, url) => void set.push([id, url]),
    });
    expect(n).toBe(1);
    expect(set).toEqual([[1, 'https://p16.tiktokcdn.com/a.jpg']]);
  });
});
