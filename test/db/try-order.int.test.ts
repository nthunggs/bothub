// Thử bot tạo đơn trên Postgres thật (bản tạm tự dựng), Sapo giả qua fetch, AI giả: nhiều câu nối tiếp giữ giỏ và đơn nháp qua
// trạng thái có chữ ký; không ghi dòng nào vào bảng nguồn gốc mã, giỏ, đơn nháp, lần tra đơn sai, lượt; không gọi lệnh ghi Sapo;
// chi phí AI vẫn tính như cũ; chế độ cũ (không gửi mode) chạy y như trước. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateInput } from '../../src/lib/ai-providers/types.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';
import type { AiReply } from '../../src/shared/types.js';
import { routerResult } from '../helpers/fakes.js';

function findPgBin(): string | null {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter)];
  for (const root of ['/opt/homebrew/opt', '/usr/local/opt']) {
    if (existsSync(root)) for (const d of readdirSync(root)) if (d.startsWith('postgresql')) dirs.push(path.join(root, d, 'bin'));
  }
  if (existsSync('/usr/lib/postgresql')) for (const v of readdirSync('/usr/lib/postgresql')) dirs.push(path.join('/usr/lib/postgresql', v, 'bin'));
  return dirs.find((d) => d && ['initdb', 'pg_ctl', 'postgres'].every((b) => existsSync(path.join(d, b)))) ?? null;
}
const bin = findPgBin();
if (!bin) console.warn('[test:db] BỎ QUA: không tìm thấy initdb/pg_ctl/postgres trên máy, cài PostgreSQL rồi chạy lại để kiểm trên DB thật.');

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

// ---- Sapo giả: chỉ đọc ----
const calls: { method: string; path: string }[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sapoFetch = (async (url: URL, init: RequestInit = {}) => {
  const u = new URL(String(url));
  calls.push({ method: init.method ?? 'GET', path: u.pathname });
  if (u.pathname === '/admin/products.json') {
    return json(200, { products: [{ id: 501, title: 'ISO100 5lb', variants: [{ id: 9001, title: 'Vani', price: '1690000', inventory_quantity: 7, inventory_management: 'bizweb' }, { id: 9002, title: 'Socola', price: '1690000', inventory_quantity: 2, inventory_management: 'bizweb' }] }] });
  }
  if (u.pathname === '/admin/orders.json') return json(200, { orders: [{ id: 1, name: 'SON357244', phone: '0988888888' }] });
  return json(404, {});
}) as unknown as typeof fetch;

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let tryMod: typeof import('../../src/server/api/try.js');
let script: ((i: GenerateInput<AiReply>) => Promise<AiReply>)[] = [];
const seenInputs: GenerateInput<AiReply>[] = [];

const reply = (tra_loi: string, gia: number[] = []): AiReply => ({ tra_loi, gia_nhac_toi: gia.map((g) => ({ san_pham: 'ISO100', gia_vnd: g })), do_chac: 'cao', can_nhan_vien: false, ly_do: '' });

function appFor(id: number): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'lead', scopes: [{ role: 'lead', all: true, codes: [] }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/try', tryMod.tryRoutes);
  return app;
}
const post = async (app: Hono<AppEnv>, body: Record<string, unknown>) => {
  const r = await app.request('/try', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> & { state?: string; summary?: { cart: { title: string; qty: number }[]; cart_total_vnd: number; draft: null | { total_vnd: number; lines: unknown[]; customer: { phone: string } } }; actions?: string[]; check_notes?: string[] } };
};
const counts = async () => db.one<Record<string, number>>(
  `SELECT (SELECT count(*) FROM bot_seen_products)::int AS seen, (SELECT count(*) FROM bot_cart_items)::int AS cart, (SELECT count(*) FROM draft_orders)::int AS drafts,
          (SELECT count(*) FROM bot_order_lookup_failures)::int AS failures, (SELECT count(*) FROM turns)::int AS turns`,
);

describe.skipIf(!bin)('thử bot tạo đơn trên Postgres thật', () => {
  let bot = 0;
  let page = 0;
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgtry-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    await migrate();
    tryMod = await import('../../src/server/api/try.js');
    tryMod.orderDryDeps.fetchFn = sapoFetch;
    tryMod.orderDryDeps.runAi = async (i) => {
      seenInputs.push(i);
      const step = script.shift();
      if (!step) throw new Error('hết kịch bản AI');
      return routerResult(await step(i));
    };
  });

  afterAll(async () => {
    if (!dir) return;
    await db?.closeDb().catch(() => undefined);
    try {
      execFileSync(path.join(bin!, 'pg_ctl'), ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' });
    } catch {
      // đã dừng
    }
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.query('TRUNCATE users, bots, pages, conversations, turns, usage_daily, ai_providers RESTART IDENTITY CASCADE');
    const { encrypt } = await import('../../src/lib/crypto.js');
    const { clearSapoCache } = await import('../../src/lib/sapo/client.js');
    clearSapoCache();
    tryMod.tryLimiter.reset();
    await db.query("INSERT INTO ai_providers (id, name, kind, model) VALUES (1, 'Claude giả', 'anthropic', 'claude-haiku-5-5')");
    bot = (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source, price_config_enc) VALUES ('Bot Gymplaza','Gymplaza','sapo',$1) RETURNING id", [encrypt(JSON.stringify({ store: 'gymplaza', apiKey: 'k', apiPassword: 'p' }))]))!.id;
    page = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id, order_bot) VALUES ('p1','Gymplaza.vn','facebook','meta','acc','FB·GVDD',true,$1,true) RETURNING id", [bot]))!.id;
    calls.length = 0;
    seenInputs.length = 0;
    script = [];
  });

  it('nhiều câu nối tiếp: giỏ, đơn nháp đi qua trạng thái thử; không ghi DB, không ghi Sapo; chi phí vẫn tính', async () => {
    const app = appFor(9);
    script.push(async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'iso100' });
      await i.toolHandler('them_vao_gio', { id: '9001', so_luong: 2 });
      return reply('Dạ ISO100 5lb vị Vani giá 1.690.000đ, em để 2 hộp ạ. Anh cho em tên, số điện thoại, địa chỉ nhé.', [1690000]);
    });
    const r1 = await post(app, { bot_id: bot, page_id: page, source: 'inbox', text: 'lấy 2 hộp iso100 vani', mode: 'order' });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ mode: 'order', route: 'ai', draft: expect.stringContaining('1.690.000đ'), check_notes: [], tokens: { input: 1000, output: 100, cache_read: 800 } });
    expect(r1.body.actions).toEqual(['Tìm "iso100" → 2 sản phẩm', 'Đặt giỏ: ISO100 5lb - Vani ×2']);
    expect(r1.body.summary).toMatchObject({ cart: [{ title: 'ISO100 5lb - Vani', qty: 2 }], cart_total_vnd: 3380000, draft: null });
    expect(typeof r1.body.state).toBe('string');
    // Câu sau: không tìm lại, dùng mã của câu trước (nguồn gốc nằm trong trạng thái), dựng đơn nháp
    script.push(async (i) => {
      expect(await i.toolHandler('them_vao_gio', { id: '9001', so_luong: 2 })).toMatchObject({ trang_thai: 'da_dat_so_luong' });
      await i.toolHandler('dung_don_nhap', { ten: 'Nguyễn Văn An', so_dien_thoai: '0901234567', dia_chi: '12 Tôn Thất Tùng, Đống Đa, Hà Nội', ghi_chu: null });
      return reply('Dạ shop đã ghi nhận đơn 2 hộp ISO100 Vani, tổng 3.380.000đ, nhân viên sẽ xác nhận với anh ạ.', [3380000]);
    });
    const r2 = await post(app, {
      bot_id: bot, page_id: page, source: 'inbox', text: 'giao về 12 Tôn Thất Tùng, Đống Đa, Hà Nội, SĐT 0901234567, tên Nguyễn Văn An', mode: 'order',
      history: [{ from: 'customer', text: 'lấy 2 hộp iso100 vani' }, { from: 'bot', text: r1.body.draft }], state: r1.body.state,
    });
    expect(r2.status).toBe(200);
    expect(r2.body.actions).toEqual(['Đặt giỏ: ISO100 5lb - Vani ×2', 'Đơn nháp: 1 dòng, 3.380.000 đ']);
    expect(r2.body.summary).toMatchObject({ cart: [{ qty: 2 }], draft: { total_vnd: 3380000, customer: { phone: '0901234567' } } });
    expect(r2.body.check_notes).toEqual([]);
    // Lịch sử thử vào ngữ cảnh của AI (trong khung tin khách); câu bot trước không giới thiệu lại
    expect(seenInputs[1]!.messages[0]!.content).toContain('[Khách] lấy 2 hộp iso100 vani');
    expect(seenInputs[1]!.messages[0]!.content).toContain('Bot đã nhắn trong hội thoại này');
    expect(seenInputs[1]!.tools.map((t) => t.name)).toContain('dung_don_nhap');
    // Không ghi gì vào DB của bot tạo đơn, không lượt; Sapo chỉ đọc
    expect(await counts()).toEqual({ seen: 0, cart: 0, drafts: 0, failures: 0, turns: 0 });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls.some((c) => c.path === '/admin/products.json')).toBe(true);
    // Chi phí AI tính như lần thử cũ
    expect(await db.one('SELECT turns, cost_vnd::float AS cost FROM usage_daily WHERE ai_provider_id=1')).toEqual({ turns: 2, cost: 6.4 });
  });

  it('thử theo ngôn ngữ khách: câu tiếng Trung sạch hiện "sẽ tự gửi" kèm bản dịch ngược, câu phạm cụm cấm giữ nháp kèm lý do, tiền dịch ngược cộng vào chi phí hiện ra', async () => {
    const app = appFor(9);
    let vi_: string | null = 'Còn hàng ạ.';
    tryMod.orderDryDeps.backTranslate = async () => ({ vi: vi_, failure: vi_ === null ? 'quá giờ' : null, costVnd: 2 });
    try {
      script.push(async () => reply('有货，欢迎下单。'));
      const ok = await post(app, { bot_id: bot, page_id: page, source: 'inbox', text: '这个有货吗', mode: 'order', reply_in_customer_language: true });
      expect(ok.body).toMatchObject({ route: 'ai', check_notes: [], back_translation: { vi: expect.stringContaining('Còn hàng ạ.'), verdict: 'send', cost_vnd: 2 }, costVnd: 5.2 });
      vi_ = 'Sản phẩm này chữa bệnh tiểu đường.';
      script.push(async () => reply('这个产品可以治疗糖尿病。'));
      const bad = await post(app, { bot_id: bot, page_id: page, source: 'inbox', text: '能治糖尿病吗', mode: 'order', reply_in_customer_language: true });
      expect(bad.body).toMatchObject({ route: 'ai', back_translation: { verdict: 'hold' } });
      expect(bad.body.check_notes).toEqual([expect.stringMatching(/cụm cấm.*"chữa"/)]);
      // Công tắc tắt: không dịch ngược, không có trường mới
      script.push(async () => reply('有货，欢迎下单。'));
      const off = await post(app, { bot_id: bot, page_id: page, source: 'inbox', text: '这个有货吗', mode: 'order', reply_in_customer_language: false });
      expect(off.body).not.toHaveProperty('back_translation');
      expect(off.body.check_notes).toEqual([]);
    } finally {
      delete tryMod.orderDryDeps.backTranslate;
    }
  });
  it('trạng thái giả mạo hay của người khác thì bắt đầu trống; tra đơn sai chỉ đếm trong trạng thái thử', async () => {
    script.push(async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'iso100' });
      await i.toolHandler('them_vao_gio', { id: '9001', so_luong: 1 });
      return reply('Dạ em để 1 hộp ạ.');
    });
    const r1 = await post(appFor(9), { bot_id: bot, page_id: page, source: 'inbox', text: 'lấy 1 hộp', mode: 'order' });
    // Người khác dùng lại trạng thái: không thấy giỏ, mã chưa có nguồn gốc
    script.push(async (i) => {
      expect(await i.toolHandler('them_vao_gio', { id: '9001', so_luong: 1 })).toMatchObject({ trang_thai: 'bi_chan', cong: 'nguon_goc_ma' });
      expect(await i.toolHandler('tra_trang_thai_don', { ma_don: 'SON357244', so_dien_thoai: '0901234567' })).toMatchObject({ found: false });
      return reply('Dạ em chưa xác minh được đơn, nhân viên sẽ kiểm ạ.');
    });
    const r2 = await post(appFor(10), { bot_id: bot, page_id: page, source: 'inbox', text: 'đơn SON357244 sđt 0901234567 tới đâu rồi', mode: 'order', state: r1.body.state });
    expect(r2.body.summary).toMatchObject({ cart: [] });
    expect(r2.body.check_notes).toEqual(['khách tra đơn nhưng mã đơn và số điện thoại chưa khớp']);
    expect(r2.body.actions).toEqual(['Đặt giỏ mã 9001: bị chặn (mã chưa tìm thấy hoặc quá giới hạn)', 'Tra đơn SON357244: chưa xác minh hoặc cần thêm mã đơn, số điện thoại']);
    expect(await counts()).toEqual({ seen: 0, cart: 0, drafts: 0, failures: 0, turns: 0 });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('chế độ cũ (không gửi mode): chạy bot cũ như trước; bình luận ở chế độ mới: bot mới chỉ có công cụ tra cứu', async () => {
    // Không có AI nào bật trong DB: bot cũ gọi AI thật qua router, lỗi thì chuyển nhân viên (như trước)
    const r = await post(appFor(9), { bot_id: bot, page_id: page, source: 'inbox', text: 'shop có ship không?' });
    expect(r.status).toBe(200);
    expect(r.body).not.toHaveProperty('state');
    expect(r.body).not.toHaveProperty('actions');
    expect(r.body.steps).toEqual(expect.arrayContaining([expect.stringContaining('Sổ tay Gymplaza')]));
    // Vết thử có cấu trúc cho màn Thử bot: câu mẫu khớp, lý do chuyển, model AI, số dòng sổ tay
    expect(r.body).toHaveProperty('template');
    expect(r.body).toHaveProperty('handoff_reason');
    expect(r.body).toHaveProperty('ai_model');
    expect(typeof r.body.kb_count).toBe('number');
    expect(seenInputs).toHaveLength(0);
    expect(calls).toHaveLength(0);
    script.push(async () => reply('Dạ shop có ship toàn quốc ạ, anh/chị nhắn riêng để em tư vấn nhé.'));
    const c = await post(appFor(9), { bot_id: bot, page_id: page, source: 'comment', text: 'shop có ship không?', mode: 'order' });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ mode: 'order', route: 'ai', template: null, handoff_reason: null, ai_model: expect.any(String), kb_count: expect.any(Number) });
    expect(c.body.steps).toEqual(expect.arrayContaining([expect.stringContaining('Bình luận: bot chỉ tra cứu')]));
    expect(seenInputs).toHaveLength(1);
    const names = (seenInputs[0] as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(names).toContain('tim_san_pham');
    for (const n of ['them_vao_gio', 'dung_don_nhap', 'tra_trang_thai_don']) expect(names).not.toContain(n);
    // Sai mẫu: mode lạ, lịch sử quá dài
    expect((await post(appFor(9), { bot_id: bot, source: 'inbox', text: 'x', mode: 'auto' })).status).toBe(400);
    expect((await post(appFor(9), { bot_id: bot, source: 'inbox', text: 'x', mode: 'order', history: Array(11).fill({ from: 'customer', text: 'a' }) })).status).toBe(400);
  });

  it('thẻ sản phẩm và ảnh: bot đọc thẻ như hộp thư thật, ảnh đưa cho AI, câu sau nhớ thẻ; sai dữ liệu thì báo 400', async () => {
    const shopee = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id, order_bot) VALUES ('p2','Gymplaza Việt Nam','shopee','shopee','gymplaza-viet-nam','SP·GVN',true,$1,true) RETURNING id", [bot]))!.id;
    const TITLE = 'Sữa tăng cơ PVL ISO GOLD';
    tryMod.orderDryDeps.cardLookup = async (kind, id) => (kind === 'item' && id === '111' ? { title: TITLE } : null);
    try {
      const app = appFor(9);
      script.push(async () => reply('Dạ em thấy anh/chị gửi PVL ISO GOLD, anh/chị cần em hỗ trợ gì ạ?'));
      const r = await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', card: { product_id: '111' } });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ route: 'ai', card_text: `Khách gửi thẻ sản phẩm: ${TITLE}` });
      expect(r.body.steps).toEqual(expect.arrayContaining([expect.stringContaining('Đọc thẻ sản phẩm')]));
      const prompt = (seenInputs[0] as { messages: { content: string }[] }).messages[0]!.content;
      expect(prompt).toContain(`Khách gửi thẻ sản phẩm: ${TITLE}`);
      expect(prompt).toContain('Dòng bắt đầu bằng "Khách gửi thẻ"');
      // Câu sau: lịch sử mang dòng thẻ, bot biết "cái này" là sản phẩm nào
      script.push(async () => reply('Dạ còn hàng ạ.'));
      const r2 = await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', text: 'còn hàng không', history: [{ from: 'customer', text: r.body.card_text as string }, { from: 'bot', text: 'Dạ cần hỗ trợ gì ạ?' }] });
      expect(r2.status).toBe(200);
      expect((seenInputs[1] as { messages: { content: string }[] }).messages[0]!.content).toContain(`Khách gửi thẻ sản phẩm: ${TITLE}`);
      // Thẻ chưa đọc được tên: bot không trả lời, chuyển nhân viên như thật
      const miss = await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', card: { product_id: '999' } });
      expect(miss.body).toMatchObject({ route: 'handoff' });
      expect(seenInputs).toHaveLength(2);
      // Ảnh: AI nhận ảnh và lời dặn dùng ảnh, tin chỉ có ảnh không bị chuyển nhân viên
      script.push(async () => reply('Dạ đây là hộp whey, anh/chị cần hỏi gì ạ?'));
      const img = await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', image: { media_type: 'image/jpeg', data: 'QUJD' } });
      expect(img.body).toMatchObject({ route: 'ai' });
      const last = seenInputs[2] as { images?: unknown[]; messages: { content: string }[] };
      expect(last.images).toEqual([{ mediaType: 'image/jpeg', base64: 'QUJD' }]);
      expect(last.messages[0]!.content).toContain('Khách gửi kèm 1 ảnh');
      // Sai dữ liệu
      expect((await post(app, { bot_id: bot, page_id: page, source: 'inbox', mode: 'order', card: { product_id: '111' } })).status).toBe(400);
      expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order', card: { product_id: '111' } })).status).toBe(400);
      expect((await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', card: { product_id: '1 or 1' } })).status).toBe(400);
      expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order' })).status).toBe(400);
      expect((await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', card: { product_id: '111' }, image: { media_type: 'image/jpeg', data: 'QUJD' } })).status).toBe(400);
      expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order', image: { media_type: 'image/svg+xml', data: 'QUJD' } })).status).toBe(400);
      // Danh sách sản phẩm để chọn thẻ: gian không phải sàn thì từ chối
      const bad = await app.request(`/try/products?page_id=${page}`);
      expect(bad.status).toBe(400);
    } finally {
      delete tryMod.orderDryDeps.cardLookup;
    }
  });

  it('thẻ sản phẩm Messenger: thử như khi công tắc bật, tra ra sản phẩm thì bot trả lời về đúng sản phẩm, không ra thì chuyển nhân viên; không gửi cả chữ', async () => {
    const app = appFor(9);
    script.push(async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'iso100 vani' });
      return reply('Dạ ISO100 5lb vị Vani đang có ạ, anh/chị cần size hay vị nào khác không ạ?');
    });
    const ok = await post(app, { bot_id: bot, page_id: page, source: 'inbox', mode: 'order', shared_card: { title: 'ISO100 5lb Vani', price: '1.690.000 ₫', retailer_id: '9001' } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ route: 'ai', card_text: 'Khách gửi thẻ sản phẩm: ISO100 5lb Vani, giá 1.690.000 ₫' });
    expect(ok.body.steps).toEqual(expect.arrayContaining([expect.stringContaining('công tắc thật đang TẮT')]));
    const prompt = (seenInputs[0] as { messages: { content: string }[] }).messages[0]!.content;
    expect(prompt).toContain('khách quan tâm sản phẩm ISO100 5lb Vani');
    expect(prompt).toContain('mã của gian: 9001');
    // Không có sản phẩm trong danh mục: không gọi AI, chuyển nhân viên như thật
    const miss = await post(app, { bot_id: bot, page_id: page, source: 'inbox', mode: 'order', shared_card: { title: 'Sản phẩm không hề có trong kho' } });
    expect(miss.body).toMatchObject({ route: 'handoff' });
    expect(seenInputs).toHaveLength(1);
    // Sai dữ liệu: kèm chữ, kèm ảnh, mã sai dạng, tên rỗng, gian sàn
    expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order', text: 'giá', shared_card: { title: 'A' } })).status).toBe(400);
    expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order', shared_card: { title: 'A' }, image: { media_type: 'image/jpeg', data: 'QUJD' } })).status).toBe(400);
    expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order', shared_card: { title: 'A', retailer_id: 'a b;c' } })).status).toBe(400);
    expect((await post(app, { bot_id: bot, source: 'inbox', mode: 'order', shared_card: { title: '  ' } })).status).toBe(400);
    const shopee = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, bot_id, order_bot) VALUES ('p3','Gian sàn','shopee','shopee','acc2','SP·X',true,$1,true) RETURNING id", [bot]))!.id;
    expect((await post(app, { bot_id: bot, page_id: shopee, source: 'inbox', mode: 'order', shared_card: { title: 'A' } })).status).toBe(400);
  });

  it('chọn sản phẩm để thử thẻ: tìm theo tên, tối thiểu 2 ký tự, bot không nối nguồn giá thì báo không hỗ trợ', async () => {
    const app = appFor(9);
    const find = async (q: string) => app.request(`/try/shared-products?bot_id=${bot}&q=${encodeURIComponent(q)}`);
    expect(await (await find('i')).json()).toEqual({ supported: true, products: [] });
    // Nguồn giá của bot gọi fetch toàn cục: thay bằng Sapo giả (chỉ đọc)
    vi.stubGlobal('fetch', sapoFetch);
    let r: { supported: boolean; products: { name: string }[] };
    try {
      r = (await (await find('iso100')).json()) as typeof r;
    } finally {
      vi.unstubAllGlobals();
    }
    expect(r.supported).toBe(true);
    expect(r.products.length).toBeGreaterThan(0);
    const bare = (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source) VALUES ('Bot trống','X','none') RETURNING id"))!.id;
    expect(await (await app.request(`/try/shared-products?bot_id=${bare}&q=iso100`)).json()).toEqual({ supported: false, products: [] });
    expect((await app.request('/try/shared-products?bot_id=999&q=iso100')).status).toBe(400);
  });
});
