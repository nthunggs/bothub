// Trợ lý soạn trả lời cho nhân viên (không DB, không mạng): cài đặt mặc định, gian dùng được, bỏ link ngoài sàn,
// công cụ chỉ đọc (không giỏ, không đơn, không thẻ), ghi chú khi giá sai, lời nhắn cho AI không tự giới thiệu là bot.
import { describe, expect, it } from 'vitest';
import type { RouterResult } from '../src/lib/ai-providers/router.js';
import { AiSchemaInvalid, parseJsonReply, type GenerateInput } from '../src/lib/ai-providers/types.js';
import {
  ASSIST_OUTPUT, AI_ASSIST_DEFAULTS, aiAssistSettingsOf, assistEnabledFor, assistUserMessage, draftForStaff, readOnlyStore, stripForeignLinks, type AssistReply,
} from '../src/inbox/ai-assist.js';
import type { ChatMessage } from '../src/shared/types.js';
import { fakeCatalog, MemStore } from './helpers/order-bot-fakes.js';

const result = (reply: AssistReply): RouterResult<AssistReply> => ({
  reply, usage: { input: 1000, output: 100, cacheRead: 0 }, raw: reply, model: 'm', provider: { id: 1, name: 'AI giả', kind: 'anthropic', model: 'm' }, costVnd: 2.5, attempts: [],
});
const ctx: ChatMessage[] = [
  { id: '1', from: 'customer', text: 'Shop ơi whey gold vani còn không, giá sao ạ', at: '2026-12-09T01:00:00.000Z' },
];
const base = {
  kb: [], tone: '', pageName: 'Cửa hàng A', platform: 'facebook' as const, comment: false, now: new Date('2026-12-09T01:05:00Z'), customerName: 'Lan', context: ctx,
};

describe('cài đặt trợ lý soạn', () => {
  it('chưa lưu thì dùng mặc định; giá trị sai lấy mặc định từng mục', () => {
    expect(aiAssistSettingsOf(null)).toEqual(AI_ASSIST_DEFAULTS);
    expect(aiAssistSettingsOf({ enabled: false, context_messages: 3, daily_limit: 50, page_ids: [2, 'x'] })).toEqual({ ...AI_ASSIST_DEFAULTS, enabled: false, daily_limit: 50 });
  });
  it('danh sách gian rỗng là mọi gian; tắt là không gian nào', () => {
    expect(assistEnabledFor(AI_ASSIST_DEFAULTS, 7)).toBe(true);
    expect(assistEnabledFor({ ...AI_ASSIST_DEFAULTS, page_ids: [1, 2] }, 7)).toBe(false);
    expect(assistEnabledFor({ ...AI_ASSIST_DEFAULTS, page_ids: [7] }, 7)).toBe(true);
    expect(assistEnabledFor({ ...AI_ASSIST_DEFAULTS, enabled: false }, 7)).toBe(false);
  });
});

describe('link ngoài sàn', () => {
  it('gian Shopee: bỏ link website, giữ link Shopee', () => {
    const r = stripForeignLinks('Dạ anh xem ở https://gymplaza.vn/whey hoặc https://shopee.vn/product/1/2 ạ', 'shopee');
    expect(r.removed).toEqual(['https://gymplaza.vn/whey']);
    expect(r.text).toContain('https://shopee.vn/product/1/2');
    expect(r.text).not.toContain('gymplaza');
  });
  it('gian TikTok Shop: bỏ cả tên miền trần không có https', () => {
    expect(stripForeignLinks('Xem thêm tại gymplaza.vn nha', 'tiktok_shop').removed).toEqual(['gymplaza.vn']);
  });
  it('gian Facebook: giữ nguyên', () => {
    expect(stripForeignLinks('Xem tại https://gymplaza.vn', 'facebook')).toEqual({ text: 'Xem tại https://gymplaza.vn', removed: [] });
  });
});

describe('soạn cho nhân viên', () => {
  it('chỉ có công cụ tra cứu dù danh mục dựng đơn và gửi thẻ được; giá lấy từ công cụ thì không ghi chú', async () => {
    let defs: string[] = [];
    const out = await draftForStaff({
      ...base,
      tools: { convId: 1, pageId: 1, catalog: fakeCatalog({ canOrder: true, canSendCard: true }), sapo: null, store: new MemStore() },
      runAi: async (input: GenerateInput<AssistReply>) => {
        defs = input.tools.map((t) => t.name);
        await input.toolHandler('tim_san_pham', { q: 'gold vani' });
        return result({ tra_loi: 'Dạ Whey Gold Standard 5lbs vị Vani còn hàng, giá 1.650.000đ ạ.', gia_nhac_toi: [1650000], ghi_chu: '' });
      },
    });
    expect(defs).toContain('tim_san_pham');
    expect(defs).not.toContain('them_vao_gio');
    expect(defs).not.toContain('dung_don_nhap');
    expect(defs).not.toContain('gui_the_san_pham');
    expect(out.text).toContain('1.650.000');
    expect(out.note).toBe('');
  });

  it('giá không có trong công cụ: vẫn trả câu, ghi chú để nhân viên kiểm', async () => {
    const out = await draftForStaff({
      ...base,
      tools: { convId: 1, pageId: 1, catalog: fakeCatalog(), sapo: null, store: new MemStore() },
      runAi: async () => result({ tra_loi: 'Dạ whey vani giá 1.500.000đ ạ.', gia_nhac_toi: [1500000], ghi_chu: 'chưa tra' }),
    });
    expect(out.text).toBe('Dạ whey vani giá 1.500.000đ ạ.');
    expect(out.note).toMatch(/^chưa tra · Giá cần kiểm/);
  });

  it('gian Shopee: link website bị bỏ khỏi câu và ghi vào ghi chú', async () => {
    const out = await draftForStaff({
      ...base, platform: 'shopee',
      tools: { convId: 1, pageId: 1, catalog: null, sapo: null, store: new MemStore() },
      runAi: async () => result({ tra_loi: 'Dạ anh tham khảo https://gymplaza.vn/whey ạ', gia_nhac_toi: [], ghi_chu: '' }),
    });
    expect(out.text).toBe('Dạ anh tham khảo ạ');
    expect(out.note).toContain('Đã bỏ link ngoài sàn');
  });

  it('kho chỉ đọc: không ghi giỏ, đơn; sản phẩm đã xem chỉ nhớ trong lượt', async () => {
    const mem = new MemStore();
    const ro = readOnlyStore(mem);
    await ro.rememberSeen(1, [{ source: 'sapo', item_id: '9001', product_id: '501', title: 'x', sku: null, price_vnd: 1, stock: 1 }]);
    expect(await ro.getSeen(1, 'sapo', '9001')).toMatchObject({ item_id: '9001' });
    expect(await mem.getSeen(1, 'sapo', '9001')).toBeNull();
    await expect(ro.setCartLine(1, {} as never)).rejects.toThrow();
    await expect(ro.saveDraftFromCart(1, 1, {} as never)).rejects.toThrow();
  });

  it('lời nhắn cho AI: có rào hội thoại, nhắc gian sàn, không có câu giới thiệu bot', () => {
    const m = assistUserMessage({ ...base, platform: 'shopee' });
    expect(m).toContain('<<<HOI_THOAI_KHACH');
    expect(m).toContain('Gian sàn');
    expect(m).not.toContain('trợ lý tự động');
    expect(m).not.toContain('tư vấn tự động');
  });
});

describe('đọc JSON của AI', () => {
  it('nhận JSON bọc trong một khối ```json (Gemini qua cổng OpenAI); chữ thường hay JSON sai mẫu vẫn báo lỗi', () => {
    const body = '{"tra_loi":"Dạ","gia_nhac_toi":[],"ghi_chu":""}';
    expect(parseJsonReply('```json\n' + body + '\n```', ASSIST_OUTPUT).value.tra_loi).toBe('Dạ');
    expect(parseJsonReply(body, ASSIST_OUTPUT).value.tra_loi).toBe('Dạ');
    expect(() => parseJsonReply('Dạ shop chào bạn ' + body, ASSIST_OUTPUT)).toThrow(AiSchemaInvalid);
    expect(() => parseJsonReply('```json\n{"tra_loi":1}\n```', ASSIST_OUTPUT)).toThrow('sai mẫu');
  });
});
