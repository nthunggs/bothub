// Mọi câu hỏi, bot chỉ tư vấn sản phẩm còn hàng (chốt 06/12/2026): luật trong lời nhắc của cả hai bot, kết quả công cụ
// xếp món còn hàng trước và kèm ghi chú khi có món hết, kiểm câu trả lời sau khi AI soạn.
import { describe, expect, it } from 'vitest';
import { decideOrderAnswer, ORDER_RULES } from '../src/inbox/order-bot/decide.js';
import { createToolbox } from '../src/inbox/order-bot/tools.js';
import type { PriceSource } from '../src/lib/price-sources/index.js';
import type { AiReply } from '../src/shared/types.js';
import { OUT_OF_STOCK_NOTE, stockIssues } from '../src/worker/guardrails.js';
import { decideAnswer, type AiRunner } from '../src/worker/pipeline.js';
import { buildSystemPrompt, IN_STOCK_RULE } from '../src/worker/prompt.js';
import { loadSeedKb, routerResult } from './helpers/fakes.js';
import { fakeCatalog, ITEMS, MemStore } from './helpers/order-bot-fakes.js';

const reply = (tra_loi: string, gia: number[] = [], over: Partial<AiReply> = {}): AiReply => ({
  tra_loi, gia_nhac_toi: gia.map((g) => ({ san_pham: 'x', gia_vnd: g })), do_chac: 'cao', can_nhan_vien: false, ly_do: '', ...over,
});

describe('kiểm câu trả lời: không gợi ý món đã hết hàng', () => {
  const seen = [
    { title: 'Labrada Muscle Mass Gainer 12 Lbs', price_vnd: 2190000, inStock: true },
    { title: 'ON Serious Mass 12 Lbs', price_vnd: 2380000, inStock: false },
  ];
  it('gợi ý món còn hàng thì đạt; nêu giá món đã hết mà không báo hết thì có lý do kèm tên món', () => {
    expect(stockIssues('Em gợi ý Labrada Muscle Mass Gainer 2.190.000đ ạ', [2190000], seen)).toEqual([]);
    expect(stockIssues('Em gợi ý ON Serious Mass 2.380.000đ ạ', [], seen)).toEqual(['bot nêu giá sản phẩm đã hết hàng mà không báo hết: ON Serious Mass 12 Lbs']);
    // Giá chỉ khai trong gia_nhac_toi cũng tính
    expect(stockIssues('Em gợi ý ON Serious Mass ạ', [2380000], seen)).toHaveLength(1);
  });
  it('khách hỏi đúng món đã hết và bot nói rõ là hết thì đạt; giá trùng món còn hàng (vị khác còn) không bắt nhầm', () => {
    expect(stockIssues('Dạ ON Serious Mass 2.380.000đ đang hết hàng, em gợi ý Labrada 2.190.000đ ạ', [], seen)).toEqual([]);
    const flavors = [{ title: 'Whey Gold - Vani', price_vnd: 1650000, inStock: true }, { title: 'Whey Gold - Dâu', price_vnd: 1650000, inStock: false }];
    expect(stockIssues('Whey Gold 1.650.000đ ạ', [], flavors)).toEqual([]);
    expect(stockIssues('Dạ shop giao toàn quốc ạ', [], seen)).toEqual([]);
  });
});

describe('luật còn hàng nằm trong lời nhắc của cả hai bot, áp cho mọi câu hỏi', () => {
  it('bot đang chạy (bot cũ) và bot tư vấn và tạo đơn đều có luật', () => {
    expect(IN_STOCK_RULE).toContain('Với mọi câu hỏi');
    expect(buildSystemPrompt([])).toContain(IN_STOCK_RULE);
    expect(ORDER_RULES).toContain(IN_STOCK_RULE);
  });
});

describe('bot đang chạy (bot cũ): công cụ tra giá và lưới chặn', () => {
  const priceSource: PriceSource = {
    lookup: async () => [
      { sku: 'SM-12', name: 'ON Serious Mass 12 Lbs - Chocolate', price_vnd: 2380000, stock: 0 },
      { sku: 'LB-12', name: 'Labrada Muscle Mass Gainer 12 Lbs - Chocolate', price_vnd: 2190000, stock: 168 },
    ],
    ping: async () => ({ ok: true, note: 'giả' }),
  };
  const run = (runAi: AiRunner) => decideAnswer({
    kb: [], context: [{ id: '1', from: 'customer', text: 'tư vấn sữa tăng cân', at: '' }], customerText: 'tư vấn sữa tăng cân', pageName: 'Gymplaza', platform: 'zalo_oa',
    source: 'inbox', now: new Date('2026-12-06T01:00:00Z'), isFirstBotMessage: false, priceSource, recentOrders: [], budgetExceeded: false, runAi,
  });
  it('kết quả tra giá: món còn hàng xếp trước, có nhãn còn/hết và ghi chú không gợi ý món hết', async () => {
    let out: unknown;
    await run(async (i) => {
      out = await i.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'mass', vi: null, size: null, sku: null });
      return routerResult(reply('Dạ em gợi ý Labrada Muscle Mass Gainer 12 Lbs giá 2.190.000đ, đang còn hàng ạ.', [2190000]));
    });
    expect(out).toMatchObject({ ket_qua: [{ sku: 'LB-12', con_hang: 'còn' }, { sku: 'SM-12', con_hang: 'hết' }] });
    // Ghi chú luôn dặn "không thấy trong kết quả chưa phải là hết hàng"; có món hết thì dặn thêm không gợi ý món đó
    expect((out as { ghi_chu: string }).ghi_chu).toContain(OUT_OF_STOCK_NOTE);
    expect((out as { ghi_chu: string }).ghi_chu).toContain('chưa biết còn hay hết');
  });
  it('gợi ý món còn hàng: trả lời bình thường', async () => {
    const d = await run(async (i) => {
      await i.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'mass', vi: null, size: null, sku: null });
      return routerResult(reply('Dạ em gợi ý Labrada Muscle Mass Gainer 12 Lbs giá 2.190.000đ, đang còn hàng ạ.', [2190000]));
    });
    expect(d).toMatchObject({ route: 'ai', guard: { ok: true } });
  });
  it('gợi ý món đã hết: bị chặn, không gửi cho khách, chuyển nhân viên', async () => {
    const d = await run(async (i) => {
      await i.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'mass', vi: null, size: null, sku: null });
      return routerResult(reply('Dạ em gợi ý ON Serious Mass 12 Lbs giá 2.380.000đ ạ.', [2380000]));
    });
    expect(d).toMatchObject({ route: 'blocked', replyText: null });
    expect(d.guard!.reasons.join(' ')).toContain('đã hết hàng mà không báo hết: ON Serious Mass 12 Lbs - Chocolate');
  });
  it('khách hỏi đúng món đã hết, bot báo hết và gợi ý món còn hàng: trả lời bình thường', async () => {
    const d = await run(async (i) => {
      await i.toolHandler('tra_gia_ton_kho', { ten_san_pham: 'serious mass', vi: null, size: null, sku: null });
      return routerResult(reply('Dạ ON Serious Mass 2.380.000đ hiện đang hết hàng ạ. Em gợi ý Labrada Muscle Mass Gainer 2.190.000đ còn hàng.', [2380000, 2190000]));
    });
    expect(d).toMatchObject({ route: 'ai', guard: { ok: true } });
  });
});

describe('bot tư vấn và tạo đơn: công cụ tìm sản phẩm và việc cần kiểm', () => {
  const items = [{ id: '9004', product_id: '503', title: 'ON Serious Mass 12 Lbs - Chocolate', sku: 'SM-12', price_vnd: 2380000, price_max_vnd: null, stock: 0 }, ...ITEMS];
  const catalog = fakeCatalog({ search: async () => items });
  it('tim_san_pham: món còn hàng xếp trước, có ghi chú khi có món hết; không có món hết thì không ghi chú', async () => {
    const tb = createToolbox({ convId: 50, pageId: 1, catalog, sapo: null, store: new MemStore(), kb: [] });
    const out = await tb.handler('tim_san_pham', { q: 'mass' }) as { ket_qua: { ma: string; con_hang: string }[]; ghi_chu?: string };
    expect(out.ket_qua.map((x) => x.ma)).toEqual(['9001', '9002', '9003', '9004']);
    expect(out.ket_qua.at(-1)).toMatchObject({ con_hang: 'hết' });
    expect(out.ghi_chu).toBe(OUT_OF_STOCK_NOTE);
    const ok = createToolbox({ convId: 50, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore(), kb: [] });
    expect(await ok.handler('tim_san_pham', { q: 'whey' })).not.toHaveProperty('ghi_chu');
  });
  it('nháp gợi ý món đã hết: giữ nháp nhưng gắn việc cần kiểm cho nhân viên', async () => {
    const d = await decideOrderAnswer({
      kb: loadSeedKb(), context: [{ id: '1', from: 'customer', text: 'tư vấn sữa tăng cân', at: '' }], customerText: 'tư vấn sữa tăng cân', pageName: 'Gymplaza.vn', platform: 'facebook',
      source: 'inbox', now: new Date('2026-12-06T01:00:00Z'), isFirstBotMessage: false, budgetExceeded: false,
      tools: { convId: 50, pageId: 1, catalog, sapo: null, store: new MemStore() },
      runAi: async (i) => {
        await i.toolHandler('tim_san_pham', { q: 'mass' });
        return routerResult(reply('Dạ em gợi ý ON Serious Mass 12 Lbs giá 2.380.000đ ạ.', [2380000]));
      },
    });
    expect(d).toMatchObject({ route: 'ai', priceIssues: [], guard: { ok: false }, handoffReason: expect.stringMatching(/^Cần kiểm: bot nêu giá sản phẩm đã hết hàng/) });
    expect(d.stockIssues).toEqual(['bot nêu giá sản phẩm đã hết hàng mà không báo hết: ON Serious Mass 12 Lbs - Chocolate']);
  });
});
