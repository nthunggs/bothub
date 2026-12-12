// CTKM theo từng bot (nguồn: bảng CTKM của Lark Base đã đồng bộ): điều kiện gắn vào kết quả tra giá, lưới giá, ưu đãi phần trăm, ghi chú đơn nháp,
// bot tư vấn (đường tra giá cũ) và bot tạo đơn. Không cần DB, không gọi mạng.
import { describe, expect, it } from 'vitest';
import { decideOrderAnswer } from '../src/inbox/order-bot/decide.js';
import { createToolbox } from '../src/inbox/order-bot/tools.js';
import { createPromoFinder, percentsIn, promosFor, type PromoBotRow } from '../src/inbox/promo-pricing.js';
import { decideAnswer } from '../src/worker/pipeline.js';
import type { AiReply, PriceLookupItem } from '../src/shared/types.js';
import { cust, loadSeedKb, NOW, routerResult } from './helpers/fakes.js';
import { fakeCatalog, MemStore } from './helpers/order-bot-fakes.js';

const NOW_MS = Date.parse('2026-12-11T21:30:00+07:00');
const BOT = 1;
const row = (over: Partial<PromoBotRow> = {}): PromoBotRow => ({
  id: 1, name: 'Creatine tuần lễ vàng', pitch: 'Creatine 300g đang có giá tốt', offer: 'PVL Creatine 300g giá 299.000đ, chỉ từ 08/12 đến 15/12', variant_ids: ['9003'],
  date_from: '2026-12-08', date_to: '2026-12-15', channels: ['facebook'], stores: [], enabled: true, bot_id: BOT, ...over,
});
const scope = { botId: BOT, platform: 'facebook', storeNames: ['Gymplaza'] };
const finderOf = (rows: PromoBotRow[], over: Partial<typeof scope> = {}, now = NOW_MS) => createPromoFinder(async () => rows, { ...scope, ...over }, () => now);

const reply = (r: Partial<AiReply>): AiReply => ({ tra_loi: 'Dạ', gia_nhac_toi: [], do_chac: 'cao', can_nhan_vien: false, ly_do: '', ...r });
const SAY_PROMO = reply({ tra_loi: 'Dạ Creatine 300g đang giá 299.000đ (giá thường 450.000đ), đến hết 15/12 ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 299000 }, { san_pham: 'Creatine thường', gia_vnd: 450000 }] });

async function orderTurn(promos: ReturnType<typeof finderOf> | null, platform: 'facebook' | 'shopee' = 'facebook', say: AiReply = SAY_PROMO) {
  return decideOrderAnswer({
    kb: loadSeedKb(), context: [{ id: '1', from: 'customer', text: 'creatine 300g giá sao', at: '' }], customerText: 'creatine 300g giá sao', pageName: 'Gymplaza', platform,
    source: 'inbox', now: NOW, isFirstBotMessage: false, budgetExceeded: false,
    runAi: async (i) => {
      await i.toolHandler('tim_san_pham', { q: 'creatine' });
      return routerResult(say);
    },
    tools: { convId: 50, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore(), promos },
  });
}

describe('điều kiện CTKM áp dụng cho bot', () => {
  it('đúng bot, kênh, hạn, biến thể: được gắn', () => {
    expect(promosFor([row()], scope, '9003', NOW_MS)).toHaveLength(1);
    // Hạn tính cả hai đầu theo giờ Việt Nam
    expect(promosFor([row()], scope, '9003', Date.parse('2026-12-15T23:30:00+07:00'))).toHaveLength(1);
    expect(promosFor([row()], scope, '9003', Date.parse('2026-12-08T00:10:00+07:00'))).toHaveLength(1);
  });
  it.each([
    ['sai bot', row({ bot_id: 2 }), scope, NOW_MS],
    ['chưa bật', row({ enabled: false }), scope, NOW_MS],
    ['hết hạn', row(), scope, Date.parse('2026-12-16T00:05:00+07:00')],
    ['chưa tới ngày', row(), scope, Date.parse('2026-12-07T23:55:00+07:00')],
    ['kênh khác', row({ channels: ['instagram'] }), scope, NOW_MS],
    ['nền tảng không có trong cột Kênh', row(), { ...scope, platform: 'shopee' }, NOW_MS],
    ['biến thể ngoài Sản phẩm áp dụng', row({ variant_ids: ['9001'] }), scope, NOW_MS],
    ['không ghi sản phẩm', row({ variant_ids: [] }), scope, NOW_MS],
    ['cửa hàng khác', row({ stores: ['spl'] }), scope, NOW_MS],
  ])('%s: không gắn', (_n, r, sc, now) => {
    expect(promosFor([r], sc, '9003', now)).toEqual([]);
  });
  it('mỗi bot chỉ dùng CTKM của chính nó, hai bot hai nguồn không lẫn nhau', () => {
    const rows = [row({ id: 1, bot_id: 1, name: 'CTKM bot một' }), row({ id: 2, bot_id: 2, name: 'CTKM bot hai' })];
    expect(promosFor(rows, scope, '9003', NOW_MS).map((p) => p.name)).toEqual(['CTKM bot một']);
    expect(promosFor(rows, { ...scope, botId: 2 }, '9003', NOW_MS).map((p) => p.name)).toEqual(['CTKM bot hai']);
    expect(promosFor(rows, { ...scope, botId: 3 }, '9003', NOW_MS)).toEqual([]);
  });
  it('cột Kênh trống: áp dụng mọi gian của bot (cả Shopee và TikTok Shop); có ghi thì chỉ các kênh đó', () => {
    const open = row({ channels: [] });
    for (const platform of ['facebook', 'instagram', 'zalo_oa', 'zalo_personal', 'shopee', 'tiktok_shop']) expect(promosFor([open], { ...scope, platform }, '9003', NOW_MS)).toHaveLength(1);
    expect(promosFor([open], { ...scope, platform: 'whatsapp' }, '9003', NOW_MS)).toEqual([]);
    expect(promosFor([row({ channels: ['shopee'] })], { ...scope, platform: 'shopee' }, '9003', NOW_MS)).toHaveLength(1);
    expect(promosFor([row({ channels: ['shopee'] })], { ...scope, platform: 'tiktok_shop' }, '9003', NOW_MS)).toEqual([]);
    expect(promosFor([row({ channels: ['zalo'] })], { ...scope, platform: 'zalo_personal' }, '9003', NOW_MS)).toHaveLength(1);
  });
  it('nhãn TikTok khớp gian TikTok Shop và TikTok; nhãn TikTok Shop chỉ khớp gian TikTok Shop', () => {
    expect(promosFor([row({ channels: ['tiktok'] })], { ...scope, platform: 'tiktok_shop' }, '9003', NOW_MS)).toHaveLength(1);
    expect(promosFor([row({ channels: ['tiktok'] })], { ...scope, platform: 'tiktok' }, '9003', NOW_MS)).toHaveLength(1);
    expect(promosFor([row({ channels: ['tiktok_shop'] })], { ...scope, platform: 'tiktok_shop' }, '9003', NOW_MS)).toHaveLength(1);
    expect(promosFor([row({ channels: ['tiktok_shop'] })], { ...scope, platform: 'tiktok' }, '9003', NOW_MS)).toEqual([]);
  });
  it('cửa hàng khớp theo tên gian hoặc cửa hàng Sapo', () => {
    expect(promosFor([row({ stores: ['gymplaza'] })], scope, '9003', NOW_MS)).toHaveLength(1);
  });
  it('ưu đãi phần trăm đọc được từ chữ', () => {
    expect(percentsIn('Giảm 10% toàn bộ sản phẩm Bronson và Nutricost')).toEqual([10]);
    expect(percentsIn('Giảm 12,5%')).toEqual([12.5]);
    expect(percentsIn('Tặng quà, không giảm giá')).toEqual([]);
  });
});

describe('bot tạo đơn: báo giá theo CTKM', () => {
  it('có CTKM: kết quả công cụ kèm ctkm, bot nói giá khuyến mãi qua lưới, lượt ghi tên CTKM', async () => {
    const d = await orderTurn(finderOf([row()]));
    expect(d).toMatchObject({ route: 'ai', priceIssues: [], guard: { ok: true } });
    expect(d.toolsUsed[0]).toMatchObject({ name: 'tim_san_pham', ctkm: ['Creatine tuần lễ vàng'] });
    const tb = createToolbox({ convId: 50, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore(), kb: loadSeedKb(), promos: finderOf([row()]) });
    const out = (await tb.handler('tim_san_pham', { q: 'creatine' })) as { ket_qua: { ma: string; ctkm?: { ten: string; uu_dai: string; het_han: string }[] }[]; ghi_chu?: string };
    expect(out.ket_qua[0]!.ctkm).toEqual([expect.objectContaining({ ten: 'Creatine tuần lễ vàng', het_han: '15/12/2026', uu_dai: expect.stringContaining('299.000đ') })]);
    expect(out.ghi_chu).toContain('CTKM');
  });
  it.each([
    ['sai bot', row({ bot_id: 2 })],
    ['hết hạn', row({ date_to: '2026-12-10' })],
    ['chưa bật', row({ enabled: false })],
    ['kênh khác', row({ channels: ['zalo'] })],
  ])('%s: không gắn CTKM, giá khuyến mãi bị lưới giữ nháp', async (_n, r) => {
    const d = await orderTurn(finderOf([r]));
    expect(d.toolsUsed[0]!.ctkm).toBeUndefined();
    expect(d.priceIssues.join(' ')).toContain('299.000');
    expect(d.guard?.ok).toBe(false);
  });
  it('gian Shopee: không gắn khi cột Kênh không có Shopee dù CTKM đúng bot; có Shopee hoặc để trống thì gắn', async () => {
    const d = await orderTurn(finderOf([row()], { platform: 'shopee' }), 'shopee');
    expect(d.toolsUsed[0]!.ctkm).toBeUndefined();
    expect(d.priceIssues.join(' ')).toContain('299.000');
    for (const channels of [[], ['shopee']] as const) {
      const ok = await orderTurn(finderOf([row({ channels: [...channels] })], { platform: 'shopee' }), 'shopee');
      expect(ok.toolsUsed[0]).toMatchObject({ ctkm: ['Creatine tuần lễ vàng'] });
    }
  });
  it('không có bộ CTKM: bot báo giá thường như cũ', async () => {
    const d = await orderTurn(null, 'facebook', reply({ tra_loi: 'Dạ Creatine 300g giá 450.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 450000 }] }));
    expect(d).toMatchObject({ route: 'ai', priceIssues: [], guard: { ok: true } });
  });
  it('số ngoài CTKM vẫn bị chặn', async () => {
    const d = await orderTurn(finderOf([row()]), 'facebook', reply({ tra_loi: 'Dạ giá 259.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 259000 }] }));
    expect(d.priceIssues.join(' ')).toContain('259.000');
  });
  it('ưu đãi giảm N%: giá sau giảm tính từ giá thường hợp lệ, giá khác bị chặn', async () => {
    const pct = row({ offer: 'Giảm 10% toàn bộ sản phẩm', pitch: 'Mua hôm nay giảm 10%' });
    const ok = await orderTurn(finderOf([pct]), 'facebook', reply({ tra_loi: 'Dạ giảm 10% còn 405.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 405000 }] }));
    expect(ok.priceIssues).toEqual([]);
    const bad = await orderTurn(finderOf([pct]), 'facebook', reply({ tra_loi: 'Dạ giảm 10% còn 400.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 400000 }] }));
    expect(bad.priceIssues.join(' ')).toContain('400.000');
    const tb = createToolbox({ convId: 50, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore(), kb: loadSeedKb(), promos: finderOf([pct]) });
    const out = (await tb.handler('tim_san_pham', { q: 'creatine' })) as { ket_qua: { ctkm?: { gia_sau_giam_vnd?: number }[] }[] };
    expect(out.ket_qua[0]!.ctkm![0]!.gia_sau_giam_vnd).toBe(405000);
  });
  it('lời nhắc: chỉ nói khuyến mãi có trong kết quả công cụ', async () => {
    let system = '';
    await decideOrderAnswer({
      kb: loadSeedKb(), context: [{ id: '1', from: 'customer', text: 'hi', at: '' }], customerText: 'hi', pageName: 'G', platform: 'facebook', source: 'inbox', now: NOW, isFirstBotMessage: false, budgetExceeded: false,
      runAi: async (i) => { system = i.system; return routerResult(reply({})); }, tools: { convId: 1, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore() },
    });
    expect(system).not.toContain('không hứa giảm giá, quà hay khuyến mãi');
    expect(system).toContain('chỉ được nói khuyến mãi, giảm giá, quà có trong kết quả công cụ');
  });
  it('ghi chú đơn nháp nêu tên CTKM áp dụng cho hàng trong giỏ; không CTKM thì ghi chú như cũ', async () => {
    const run = async (promos: ReturnType<typeof finderOf> | null) => {
      const store = new MemStore();
      const tb = createToolbox({ convId: 50, pageId: 1, catalog: fakeCatalog(), sapo: null, store, kb: loadSeedKb(), promos });
      await tb.handler('tim_san_pham', { q: 'creatine' });
      await tb.handler('them_vao_gio', { id: '9003', so_luong: 1 });
      await tb.handler('dung_don_nhap', { ten: 'Nguyễn Văn An', so_dien_thoai: '0901234567', dia_chi: '12 Lê Lợi, Bến Nghé, Quận 1, TP.HCM', ghi_chu: 'giao giờ hành chính' });
      return store.drafts[0]!.customer.note;
    };
    expect(await run(finderOf([row()]))).toBe('giao giờ hành chính | CTKM đang áp dụng: Creatine tuần lễ vàng');
    expect(await run(finderOf([row({ bot_id: 2 })]))).toBe('giao giờ hành chính');
    expect(await run(null)).toBe('giao giờ hành chính');
  });
});

describe('bot tư vấn (đường tra giá cũ)', () => {
  const source = (items: PriceLookupItem[]) => ({ lookup: async () => items, ping: async () => ({ ok: true, note: '' }) });
  const run = (promos: ReturnType<typeof finderOf> | null, say: AiReply = SAY_PROMO) =>
    decideAnswer({
      kb: loadSeedKb(), context: [cust('m-1', 'creatine 300g giá sao')], customerText: 'creatine 300g giá sao', pageName: 'Gymplaza', platform: 'facebook', source: 'inbox', now: NOW, isFirstBotMessage: false,
      priceSource: source([{ sku: 'CR-300', name: 'Creatine Monohydrate 300g', price_vnd: 450000, stock: 20, variant_id: '9003' }]), promos, recentOrders: [], budgetExceeded: false,
      runAi: async (i) => { await i.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'creatine', vi: null, size: null, sku: null }); return routerResult(say); },
    });
  it('có CTKM: nói giá khuyến mãi được, lượt ghi tên CTKM', async () => {
    const d = await run(finderOf([row()]));
    expect(d).toMatchObject({ route: 'ai', guard: { ok: true } });
    expect(d.toolsUsed[0]).toMatchObject({ ctkm: ['Creatine tuần lễ vàng'] });
  });
  it('sai bot: giá khuyến mãi bị chặn', async () => {
    for (const r of [row({ bot_id: 2 })]) {
      const d = await run(finderOf([r]));
      expect(d.route).toBe('blocked');
      expect(d.guard?.reasons.join(' ')).toContain('299000');
    }
  });
  it('không có bộ CTKM: giá thường như cũ', async () => {
    const d = await run(null, reply({ tra_loi: 'Dạ giá 450.000đ ạ.', gia_nhac_toi: [{ san_pham: 'Creatine', gia_vnd: 450000 }] }));
    expect(d.route).toBe('ai');
  });
});
