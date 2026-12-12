// Bot tư vấn và tạo đơn (chốt 07/12/2026): văn phong dân tập gym, chỉ báo giá khi khách hỏi, trả lời bình luận chỉ bằng công cụ tra cứu.
import { describe, expect, it } from 'vitest';
import { buildOrderUserMessage, FACTS_RULE, GYM_VOICE_RULE, ORDER_RULES, orderRulesFor, PRICE_WHEN_ASKED_RULE } from '../src/inbox/order-bot/decide.js';
import { pricedWithoutAsk } from '../src/inbox/order-bot/gates.js';
import { orderToolsContext, type OrderBotEnv } from '../src/inbox/order-bot/index.js';
import { toolNames } from '../src/inbox/order-bot/tools.js';
import type { SapoClient } from '../src/lib/sapo/client.js';
import type { PageRow } from '../src/worker/repo.js';
import { MemStore } from './helpers/order-bot-fakes.js';

describe('luật của bot tư vấn và tạo đơn', () => {
  it('lời nhắc có luật văn phong dân tập gym và luật chỉ báo giá khi khách hỏi', () => {
    expect(ORDER_RULES).toContain(`18. ${GYM_VOICE_RULE}`);
    expect(ORDER_RULES).toContain(`19. ${PRICE_WHEN_ASKED_RULE}`);
    // Luật 20 (thành phần, hướng dẫn sử dụng) chỉ có ở lượt có nguồn hai mục đó: công tắc tắt thì bộ luật của bot giữ nguyên
    expect(orderRulesFor(false)).toBe(ORDER_RULES);
    expect(ORDER_RULES).not.toContain('thanh_phan');
    expect(orderRulesFor(true)).toBe(`${ORDER_RULES}\n${FACTS_RULE}`);
    expect(FACTS_RULE.startsWith('20. ')).toBe(true);
    expect(GYM_VOICE_RULE).toMatch(/người tập gym lâu năm/);
    expect(GYM_VOICE_RULE).toMatch(/Không dùng giọng tổng đài/);
    expect(PRICE_WHEN_ASKED_RULE).toMatch(/chỉ nêu giá khi khách hỏi giá/);
    // Luật gợi ý sản phẩm không còn bắt kèm giá
    expect(ORDER_RULES).not.toContain('lựa chọn còn hàng kèm giá');
  });
  it('tin user của bình luận dặn trả lời ngắn, không hỏi số điện thoại, mời nhắn riêng; tin nhắn riêng thì không có dòng đó', () => {
    const base = { pageName: 'Gymplaza', platform: 'facebook' as const, now: new Date('2026-12-07T00:00:00Z'), isFirstBotMessage: false, context: [], canOrder: true, canSendCard: false };
    const comment = buildOrderUserMessage({ ...base, source: 'comment' });
    expect(comment).toContain('Trả lời bình luận: tối đa 2 câu');
    expect(comment).toContain('mời khách nhắn tin riêng');
    expect(comment).not.toContain('dựng được đơn nháp');
    expect(comment).toContain('không gửi thẻ sản phẩm');
    // Nhắn riêng theo bình luận đã là tin riêng: không mời "nhắn tin riêng cho shop" nữa
    const pr = buildOrderUserMessage({ ...base, source: 'private_reply' });
    expect(pr).toContain('tin nhắn riêng đầu tiên gửi cho khách vừa bình luận');
    expect(pr).not.toContain('nhắn tin riêng cho shop');
    expect(pr).not.toContain('dựng được đơn nháp');
    const inbox = buildOrderUserMessage({ ...base, source: 'inbox' });
    expect(inbox).toContain('Gian này dựng được đơn nháp');
    expect(inbox).not.toContain('Trả lời bình luận');
  });
});

describe('đo việc nêu giá khi khách không hỏi', () => {
  it('khách không hỏi giá mà câu trả lời có giá: tính là nêu giá không hỏi', () => {
    expect(pricedWithoutAsk('Dạ em gợi ý Whey Gold 1.650.000đ ạ', ['em mới tập muốn tăng cơ'], false)).toBe(true);
  });
  it('khách hỏi giá, nêu ngân sách hoặc viết tắt "bn": không tính', () => {
    for (const ask of ['whey gold giá bao nhiêu', 'hộp này bn shop', 'tầm 1 triệu có mass nào không', 'loại đó nhiêu tiền', 'có giảm giá không']) {
      expect(pricedWithoutAsk('Dạ Whey Gold 1.650.000đ ạ', [ask], false)).toBe(false);
    }
  });
  it('chữ dễ nhầm của khách tập gym không tính là hỏi giá: giảm cân, đánh giá, giá trị, thắc mắc, "bn ơi", 5 km, 70kg', () => {
    for (const notAsk of ['mình muốn giảm cân giảm mỡ', 'shop đánh giá loại nào tốt', 'giá trị dinh dưỡng thế nào', 'mình thắc mắc cách dùng', 'bn ơi tư vấn mình với', 'nhà mình cách 5 km', 'mình nặng 70kg cao 1m7']) {
      expect(pricedWithoutAsk('Dạ Whey Gold 1.650.000đ ạ', [notAsk], false), notAsk).toBe(true);
    }
    expect(pricedWithoutAsk('Dạ Whey Gold 1.650.000đ ạ', ['gia sao shop'], false)).toBe(false);
    expect(pricedWithoutAsk('Dạ Whey Gold 1.650.000đ ạ', ['loại này mắc không'], false)).toBe(false);
    // Khách hỏi giao hàng: nêu mức miễn phí ship theo sổ tay không tính là báo giá khi không hỏi
    expect(pricedWithoutAsk('Dạ đơn từ 1.500.000đ được miễn phí ship ạ', ['ship về Đà Nẵng được không'], false)).toBe(false);
  });
  it('câu không có giá, hoặc lượt bot đụng giỏ, đơn: không tính', () => {
    expect(pricedWithoutAsk('Dạ em gợi ý Whey Gold, còn hàng ạ', ['em mới tập muốn tăng cơ'], false)).toBe(false);
    expect(pricedWithoutAsk('Dạ em đã thêm 1 hộp, tiền hàng 1.650.000đ ạ', ['lấy 1 hộp nhé'], true)).toBe(false);
  });
  it('chỉ xét 3 tin gần nhất của khách: câu hỏi giá đã cũ thì không còn tính là đang hỏi', () => {
    const old = ['whey gold giá bao nhiêu', 'ok', 'thế còn creatine dùng sao', 'uống lúc nào'];
    expect(pricedWithoutAsk('Dạ creatine 450.000đ, uống sau tập ạ', old, false)).toBe(true);
  });
});

describe('công cụ của bot theo loại tin', () => {
  const sapo = {} as SapoClient;
  const env: OrderBotEnv = { store: new MemStore(), sapoFor: () => sapo, bridgeProducts: async () => [] };
  const page: Pick<PageRow, 'id' | 'channel_kind' | 'platform' | 'bot'> = {
    id: 2, channel_kind: 'zalo', platform: 'zalo_oa', bot: { id: 1, name: 'Bot Gymplaza', brand: 'Gymplaza', price_source: 'sapo', price_config_enc: 'enc' },
  };
  it('tin nhắn riêng ở gian tra Sapo: có giỏ, đơn nháp, tra đơn', () => {
    const ctx = orderToolsContext(env, page, 5, 'oa-1');
    expect(toolNames(ctx.catalog, ctx.sapo !== null)).toEqual(expect.arrayContaining(['tim_san_pham', 'them_vao_gio', 'dung_don_nhap', 'tra_trang_thai_don', 'ton_theo_cua_hang']));
  });
  it('bình luận và nhắn riêng theo bình luận: chỉ tra cứu, không giỏ, không đơn nháp, không tra đơn, không thẻ sản phẩm', () => {
    for (const source of ['comment', 'private_reply'] as const) {
      const ctx = orderToolsContext(env, page, 5, 'oa-1', source);
      const names = toolNames(ctx.catalog, ctx.sapo !== null);
      expect(names).toEqual(expect.arrayContaining(['tim_san_pham', 'chi_tiet_san_pham', 'tra_chinh_sach', 'tinh_bmi']));
      for (const n of ['xem_gio', 'them_vao_gio', 'sua_gio', 'xoa_khoi_gio', 'dung_don_nhap', 'tra_trang_thai_don', 'gui_the_san_pham']) expect(names).not.toContain(n);
      // Danh mục vẫn tìm được sản phẩm
      expect(typeof ctx.catalog?.search).toBe('function');
    }
  });
});
