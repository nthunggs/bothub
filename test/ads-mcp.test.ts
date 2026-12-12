// Client MCP qua HTTP và bộ đọc quảng cáo Meta (không gọi mạng): bắt tay, gọi công cụ, đọc phản hồi JSON và SSE, phân trang, và các dạng dữ liệu
// đã thấy ở máy chủ thật ngày 08/12/2026. Kèm lịch đọc của vòng đồng bộ quảng cáo và phép gộp doanh thu Sapo theo ngày.
import { describe, expect, it } from 'vitest';
import { metaAdsReader, newConversationId, parseAdAccounts, parseAdDayRows, parseCreatives } from '../src/lib/ads/meta-mcp.js';
import { McpError, normalizeMcpUrl, openMcp, pickRpc } from '../src/lib/mcp/http-client.js';
import { daysBack } from '../src/worker/ads-sync.js';
import { aggregateDay, dayBounds, daysToRead } from '../src/worker/sapo-daily-sales.js';

type Handler = (tool: string, args: Record<string, unknown>) => unknown;

/** Máy chủ MCP giả: trả initialize, nhận notifications/initialized, tools/call theo handler. sse = trả luồng SSE thay vì JSON. */
function fakeServer(handler: Handler, opts: { sse?: boolean; status?: number } = {}) {
  const calls: { method: string; headers: Record<string, string>; params: Record<string, unknown> }[] = [];
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: Record<string, unknown> };
    calls.push({ method: body.method, headers: init?.headers as Record<string, string>, params: body.params ?? {} });
    if (opts.status) return new Response('{}', { status: opts.status });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = body.method === 'initialize'
      ? { protocolVersion: '2025-03-26', serverInfo: { name: 'fake-ads' }, capabilities: {} }
      : { content: [{ type: 'text', text: JSON.stringify(handler(String(body.params?.name), (body.params?.arguments ?? {}) as Record<string, unknown>)) }] };
    const rpc = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
    return opts.sse
      ? new Response(`event: message\ndata: ${rpc}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' } })
      : new Response(rpc, { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' } });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe('client MCP qua HTTP', () => {
  it('bắt tay rồi gọi công cụ: gửi Bearer, giữ mã phiên và phiên bản giao thức máy chủ chọn; đọc được cả JSON lẫn SSE', async () => {
    for (const sse of [false, true]) {
      const s = fakeServer(() => ({ hello: 'world' }), { sse });
      const session = await openMcp('https://mcp.example.com/ads', 'tok-123', s.fetchFn);
      expect(session.serverName).toBe('fake-ads');
      expect(await session.callTool('x', { a: 1 })).toEqual({ hello: 'world' });
      expect(s.calls.map((c) => c.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
      expect(s.calls[0]!.headers.Authorization).toBe('Bearer tok-123');
      expect(s.calls[2]!.headers['Mcp-Session-Id']).toBe('sess-1');
      expect(s.calls[2]!.headers['MCP-Protocol-Version']).toBe('2025-03-26');
      expect(s.calls[2]!.params).toEqual({ name: 'x', arguments: { a: 1 } });
    }
  });

  it('máy chủ từ chối mã truy cập thì báo lỗi auth, không lộ mã trong lời báo', async () => {
    const err = await openMcp('https://mcp.example.com/ads', 'tok-secret', fakeServer(() => null, { status: 401 }).fetchFn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpError);
    expect((err as McpError).kind).toBe('auth');
    expect((err as McpError).message).not.toContain('tok-secret');
  });

  it('công cụ báo isError thì ném lỗi tool', async () => {
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id?: number; method: string };
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18' } : { isError: true, content: [{ type: 'text', text: 'Invalid field' }] };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const session = await openMcp('https://mcp.example.com/ads', 't', fetchFn);
    await expect(session.callTool('ads_get_ad_entities', {})).rejects.toMatchObject({ kind: 'tool' });
  });

  it('chỉ nhận địa chỉ https công khai; đọc đúng phản hồi theo id trong luồng SSE nhiều khối', () => {
    expect(normalizeMcpUrl('https://mcp.facebook.com/ads/')).toBe('https://mcp.facebook.com/ads');
    for (const bad of ['http://mcp.facebook.com/ads', 'https://localhost/x', 'https://10.0.0.5/x', 'https://user:pw@mcp.facebook.com/ads', 'https://bot-cs-db/x', 'not a url']) expect(normalizeMcpUrl(bad)).toBeNull();
    const sse = 'data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n';
    expect(pickRpc('text/event-stream', sse, 7)?.result).toEqual({ ok: true });
    expect(pickRpc('application/json', 'oops', 7)).toBeNull();
  });
});

describe('bộ đọc quảng cáo Meta qua MCP', () => {
  const dayRow = (id: string, day: string, spend: string, extra: Record<string, unknown> = {}) => ({
    date_start: day, date_stop: day, id, name: `ad ${id}`, creative_id: `cr-${id}`, effective_status: 'ACTIVE', campaign_name: 'Chiến dịch', adset_name: 'Nhóm',
    amount_spent: { value: spend, unit: 'VND' }, impressions: '5124', clicks: '159', omni_purchase: '5', omni_purchase_values: { value: '5580000', unit: 'VND' },
    'actions:onsite_conversion.messaging_conversation_started_7d': '13', ...extra,
  });

  it('đọc đúng dạng dữ liệu thật: tài khoản, dòng quảng cáo theo ngày (mảng nằm trong chuỗi JSON), mẫu quảng cáo', () => {
    const accounts = parseAdAccounts({ ad_accounts: [
      { ad_account_id: '111', ad_account_name: 'Tài khoản A', business_name: 'Doanh nghiệp A', account_status: 'ACTIVE', is_queryable: true, is_ads_mcp_enabled: true, currency: 'VND' },
      { ad_account_id: '222', ad_account_name: 'Tài khoản B', account_status: 'DISABLED', is_queryable: false, not_queryable_reason: 'flagged', is_ads_mcp_enabled: true },
      { ad_account_id: '333', ad_account_name: 'Tài khoản C', is_queryable: true, is_ads_mcp_enabled: false, is_ads_mcp_disabled_reason: 'rolling out' },
    ] });
    expect(accounts.map((a) => [a.externalId, a.queryable, a.note])).toEqual([['111', true, null], ['222', false, 'flagged'], ['333', false, 'rolling out']]);

    const rows = parseAdDayRows({ ad_entities: JSON.stringify([dayRow('9', '2026-12-06', '262348'), dayRow('9', '2026-12-07', '54267', { omni_purchase: null, omni_purchase_values: null }), { id: '10' }]) });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ adId: '9', day: '2026-12-06', spend: 262348, currency: 'VND', impressions: 5124, clicks: 159, messagingStarted: 13, purchases: 5, purchaseValue: 5580000, creativeId: 'cr-9', campaignName: 'Chiến dịch' });
    expect(rows[1]).toMatchObject({ day: '2026-12-07', spend: 54267, purchases: 0, purchaseValue: 0 });

    const creatives = parseCreatives({ ad_creatives: [{ id: 'cr-9', name: 'Tên mẫu', body: 'Nội dung', thumbnail_url: 'https://cdn.example/t.jpg', effective_object_story_id: '123_456' }, { id: 'cr-10', thumbnail_url: 'javascript:alert(1)' }] });
    expect(creatives).toEqual([
      { id: 'cr-9', name: 'Tên mẫu', title: null, body: 'Nội dung', thumbnailUrl: 'https://cdn.example/t.jpg', postId: '123_456' },
      { id: 'cr-10', name: null, title: null, body: null, thumbnailUrl: null, postId: null },
    ]);
  });

  it('đọc hết các trang, giữ nguyên tham số giữa các trang, luôn gửi client_conversation_id 20 ký tự và cờ chạy theo lịch', async () => {
    const seen: Record<string, unknown>[] = [];
    const s = fakeServer((tool, args) => {
      seen.push({ tool, ...args });
      if (tool === 'ads_get_ad_accounts') return args.cursor ? { ad_accounts: [{ ad_account_id: '2', ad_account_name: 'B' }], next_cursor: null } : { ad_accounts: [{ ad_account_id: '1', ad_account_name: 'A' }], next_cursor: 'c1' };
      if (tool === 'ads_get_ad_entities') return args.cursor ? { ad_entities: JSON.stringify([dayRow('2', '2026-12-07', '10')]), pagination: {} } : { ad_entities: JSON.stringify([dayRow('1', '2026-12-07', '20')]), pagination: { next_cursor: 'p2' } };
      return { ad_creatives: [{ id: 'cr-1' }] };
    });
    const reader = metaAdsReader(await openMcp('https://mcp.example.com/ads', 't', s.fetchFn), { scheduled: true });
    expect((await reader.listAccounts()).map((a) => a.externalId)).toEqual(['1', '2']);
    expect((await reader.adsDaily('1', '2026-12-06', '2026-12-07')).map((r) => r.adId)).toEqual(['1', '2']);
    expect(await reader.creatives(['cr-1'])).toHaveLength(1);
    const entityCalls = seen.filter((c) => c.tool === 'ads_get_ad_entities');
    expect(entityCalls[0]).toMatchObject({ ad_account_id: '1', level: 'ad', time_increment: '1', time_range: '{"since":"2026-12-06","until":"2026-12-07"}' });
    expect({ ...entityCalls[1], cursor: undefined }).toEqual({ ...entityCalls[0], cursor: undefined });
    for (const c of seen) {
      expect(String(c.client_conversation_id)).toMatch(/^[A-Za-z0-9]{20}$/);
      expect(c.scheduled_task_run).toBe(true);
    }
    expect(new Set(seen.map((c) => c.client_conversation_id)).size).toBe(1);
    expect(newConversationId()).toMatch(/^[A-Za-z0-9]{20}$/);
  });
});

describe('đăng nhập Meta để đọc quảng cáo', () => {
  it('hộp thoại xin đúng hai quyền đọc quảng cáo qua MCP và dùng chung địa chỉ callback của nối Trang', async () => {
    const { metaAdsAuthUrl, metaRedirectUri } = await import('../src/channels/meta/graph.js');
    const u = new URL(metaAdsAuthUrl('st-1', { id: '123456' }));
    expect(u.hostname).toBe('www.facebook.com');
    expect(u.pathname).toMatch(/\/dialog\/oauth$/);
    expect(Object.fromEntries(u.searchParams)).toEqual({ client_id: '123456', redirect_uri: metaRedirectUri(), state: 'st-1', scope: 'ads_read,ads_mcp_management', response_type: 'code' });
  });

  it('thông tin kèm lượt đăng nhập đọc từ cookie: hỏng hoặc thiếu thì là kết nối mới không tên', async () => {
    const { readAdsInfo } = await import('../src/server/api/channels.js');
    const enc = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
    expect(readAdsInfo(enc({ label: 'Doanh nghiệp A', connection: 7 }))).toEqual({ label: 'Doanh nghiệp A', connection: 7 });
    expect(readAdsInfo(enc({ label: 'x'.repeat(200), connection: -1 }))).toEqual({ label: 'x'.repeat(80), connection: null });
    expect(readAdsInfo('không-phải-json')).toEqual({ label: '', connection: null });
    expect(readAdsInfo(undefined)).toEqual({ label: '', connection: null });
  });
});

describe('đăng nhập OAuth của máy chủ MCP (client tự đăng ký, PKCE)', () => {
  const SERVER = 'https://ads.example.com/open_mcp/ads-layer';
  /** Máy chủ giả theo đúng kiểu MCP quảng cáo của TikTok: protected-resource chỉ tới máy chủ cấp quyền nằm dưới /oauth */
  function fakeOAuth(opts: { tokenStatus?: number; tokenBody?: unknown } = {}) {
    const calls: { url: string; body: string }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, body: String(init?.body ?? '') });
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
      if (u === 'https://ads.example.com/.well-known/oauth-protected-resource/open_mcp/ads-layer') return json({ resource: SERVER, authorization_servers: [`${SERVER}/oauth`], scopes_supported: ['mcp:ads'] });
      if (u === `${SERVER}/oauth/.well-known/openid-configuration`) return json({ authorization_endpoint: `${SERVER}/oauth/authorize`, token_endpoint: `${SERVER}/oauth/token`, registration_endpoint: `${SERVER}/oauth/register` });
      if (u === `${SERVER}/oauth/register`) return json({ client_id: 'client-abc' }, 201);
      if (u === `${SERVER}/oauth/token`) return json(opts.tokenBody ?? { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 }, opts.tokenStatus ?? 200);
      return json({}, 404);
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
  }

  it('tìm địa chỉ đăng nhập, đăng ký client, dựng địa chỉ xin quyền có PKCE, đổi mã và làm mới token', async () => {
    const { authorizeUrl, discoverOAuth, exchangeAuthCode, newPkce, refreshTokens, registerClient } = await import('../src/lib/mcp/oauth.js');
    const f = fakeOAuth();
    const ep = await discoverOAuth(SERVER, f.fetchFn);
    expect(ep).toEqual({ register: `${SERVER}/oauth/register`, authorize: `${SERVER}/oauth/authorize`, token: `${SERVER}/oauth/token`, scopes: ['mcp:ads'] });
    expect(await registerClient(ep, 'https://bot.example/api/ads-connect/callback', 'botHub', f.fetchFn)).toBe('client-abc');
    expect(JSON.parse(f.calls.at(-1)!.body)).toMatchObject({ redirect_uris: ['https://bot.example/api/ads-connect/callback'], token_endpoint_auth_method: 'none' });
    const pkce = newPkce();
    const url = new URL(authorizeUrl(ep, { clientId: 'client-abc', redirectUri: 'https://bot.example/cb', state: 's1', challenge: pkce.challenge, resource: SERVER }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ response_type: 'code', resource: SERVER, client_id: 'client-abc', redirect_uri: 'https://bot.example/cb', code_challenge: pkce.challenge, code_challenge_method: 'S256', state: 's1', scope: 'mcp:ads' });
    expect(await exchangeAuthCode(ep, { clientId: 'client-abc', redirectUri: 'https://bot.example/cb', code: 'c1', verifier: pkce.verifier, resource: SERVER }, f.fetchFn)).toEqual({ accessToken: 'at-1', refreshToken: 'rt-1', expiresIn: 3600 });
    expect(Object.fromEntries(new URLSearchParams(f.calls.at(-1)!.body))).toMatchObject({ grant_type: 'authorization_code', code: 'c1', code_verifier: pkce.verifier, client_id: 'client-abc' });
    await refreshTokens(ep, { clientId: 'client-abc', refreshToken: 'rt-1', resource: SERVER }, f.fetchFn);
    expect(Object.fromEntries(new URLSearchParams(f.calls.at(-1)!.body))).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-1' });
  });

  it('máy chủ từ chối mã làm mới thì báo cần đăng nhập lại; máy chủ không cho tự đăng ký thì báo rõ', async () => {
    const { discoverOAuth, McpOAuthError, refreshTokens, registerClient } = await import('../src/lib/mcp/oauth.js');
    const f = fakeOAuth({ tokenStatus: 400, tokenBody: { error: 'invalid_grant' } });
    const ep = await discoverOAuth(SERVER, f.fetchFn);
    const err = await refreshTokens(ep, { clientId: 'c', refreshToken: 'rt-secret', resource: SERVER }, f.fetchFn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpOAuthError);
    expect((err as InstanceType<typeof McpOAuthError>).reauth).toBe(true);
    expect((err as Error).message).not.toContain('rt-secret');
    await expect(registerClient({ ...ep, register: null }, 'https://bot.example/cb', 'botHub', f.fetchFn)).rejects.toThrow('không cho client tự đăng ký');
    const none = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
    await expect(discoverOAuth(SERVER, none)).rejects.toThrow('Không tìm thấy địa chỉ đăng nhập');
  });
});

describe('lịch đồng bộ và doanh thu theo ngày', () => {
  const at = (iso: string): number => Date.parse(iso);

  it('quảng cáo: mỗi ngày một lượt 7 ngày sau 02:00 giờ Việt Nam, còn lại chỉ hôm qua và hôm nay', () => {
    expect(daysBack(at('2026-12-08T01:30:00+07:00'), '2026-12-07')).toBe(1);
    expect(daysBack(at('2026-12-08T02:10:00+07:00'), '2026-12-07')).toBe(7);
    expect(daysBack(at('2026-12-08T09:00:00+07:00'), '2026-12-08')).toBe(1);
  });

  it('doanh thu: gộp theo nguồn đơn, bỏ đơn trùng và đơn ngoài ngày (giờ Việt Nam), đơn huỷ không tính tiền', () => {
    const day = '2026-12-07';
    expect(dayBounds(day).from).toBe(at('2026-12-06T17:00:00Z'));
    const o = (id: number, created: string, total: number, source: string, extra: Record<string, unknown> = {}) => ({ raw: { id, created_on: created, total_price: total, source_name: source, ...extra }, bucket: 'open' as const });
    const rows = aggregateDay([
      o(1, '2026-12-07T00:05:00+07:00', 500_000, 'web'),
      o(1, '2026-12-07T00:05:00+07:00', 500_000, 'web'), // trùng
      o(2, '2026-12-07T23:59:00+07:00', 300_000, 'web'),
      o(3, '2026-12-07T10:00:00+07:00', 900_000, 'pos'),
      o(4, '2026-12-06T23:59:00+07:00', 700_000, 'web'), // hôm trước
      o(5, '2026-12-07T12:00:00+07:00', 400_000, 'web', { cancelled_on: '2026-12-07T13:00:00+07:00' }),
      { raw: { id: 6, created_on: '2026-12-07T12:00:00+07:00', total_price: 100_000, source_name: 'pos' }, bucket: 'cancelled' as const },
    ], day);
    expect(rows.sort((a, b) => a.source.localeCompare(b.source))).toEqual([
      { source: 'pos', orders: 1, revenue: 900_000, cancelled: 1 },
      { source: 'web', orders: 2, revenue: 800_000, cancelled: 1 },
    ]);
  });

  it('doanh thu: ban ngày chỉ đọc hôm qua và hôm nay; ban đêm thêm 7 ngày gần nhất và tối đa 3 ngày còn thiếu', () => {
    expect(daysToRead(at('2026-12-08T10:00:00+07:00'), new Set())).toEqual(['2026-12-07', '2026-12-08']);
    const night = daysToRead(at('2026-12-08T23:30:00+07:00'), new Set(['2026-11-30']));
    expect(night).toContain('2026-12-01');
    expect(night).not.toContain('2026-11-30'); // đã có
    expect(night.filter((d) => d < '2026-12-01')).toEqual(['2026-11-27', '2026-11-28', '2026-11-29']);
  });
});

describe('đăng nhập quảng cáo xong quay về trang Kết nối', () => {
  it('callback thiếu state chuyển về /admin/connect?kenh=quang-cao kèm kết quả lỗi', async () => {
    const { adsConnectCallbackRoutes } = await import('../src/server/api/data-connections.js');
    const res = await adsConnectCallbackRoutes.request('/');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/admin/connect?kenh=quang-cao&qc=loi');
  });
});
