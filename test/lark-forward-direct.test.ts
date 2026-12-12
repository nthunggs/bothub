// Quy tắc "chỉ dịch khi khách viết tiếng Anh" ở cả hai chiều, dịch khi anh nhắn thẳng từ khung soạn botHub, lưu bản dịch vào tin,
// và ảnh nhân viên gửi qua WhatsApp quét mã chuyển sang ảnh của WhatsApp (xoá bản trên máy chủ ngay).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn(), withTx: vi.fn() }));

import { attachmentMediaIdsOf } from '../src/channels/bridge/client.js';
import type { OutgoingFile } from '../src/inbox/attachments.js';
import { forwardCustomerMessage, type ForwardDeps } from '../src/inbox/lark-forward/forward.js';
import { handleLarkMessage, type ReplyDeps, type TargetConv } from '../src/inbox/lark-forward/reply.js';
import { translateStaffDirect, type StaffDirectDeps, type StaffDirectInput } from '../src/inbox/lark-forward/staff-direct.js';
import { chooseOutbound, translateInbound, translateOutbound, TRANSLATED_LANG, type TranslateAi } from '../src/lib/translate/translate.js';
import { adoptSentMedia } from '../src/inbox/qr-sent-media.js';
import { withTx } from '../src/db/index.js';
import type { InboundMessage } from '../src/inbox/types.js';
import { routerResult } from './helpers/fakes.js';

const OPEN_ID = 'ou_recipient1';
/** AI giả trả đúng {lang, translation} */
const fakeAi = (lang: string, translation: string): TranslateAi => (async () => ({ ...routerResult({} as never), reply: { lang, translation } })) as unknown as TranslateAi;

describe('tin khách vào: chỉ có bản dịch khi khách viết tiếng Anh', () => {
  it('tiếng Anh: có bản dịch tiếng Việt', async () => {
    expect(TRANSLATED_LANG).toBe('en');
    expect(await translateInbound('How much?', fakeAi('en', 'Giá bao nhiêu?'))).toEqual({ lang: 'en', vietnamese: 'Giá bao nhiêu?' });
  });
  it('tiếng Trung, tiếng Việt, không nhận ra: không có bản dịch dù AI có trả', async () => {
    for (const lang of ['zh', 'vi', 'und', 'ja']) {
      expect(await translateInbound('xxx', fakeAi(lang, 'Bản dịch AI lỡ trả'))).toEqual({ lang, vietnamese: null });
    }
    // tiếng Anh nhưng AI trả bản dịch rỗng
    expect(await translateInbound('ok', fakeAi('en', '  '))).toEqual({ lang: 'en', vietnamese: null });
  });
});

/** AI giả trả lần lượt từng câu trả lời, ghi lại chỉ dẫn hệ thống mỗi lần gọi */
const seqAi = (replies: { lang: string; translation: string }[]) => {
  const systems: string[] = [];
  const fn = (async (input: { system: string }) => {
    systems.push(input.system);
    return { ...routerResult({} as never), reply: replies[Math.min(systems.length - 1, replies.length - 1)] };
  }) as unknown as TranslateAi;
  return { fn, systems };
};

describe('bản dịch trùng câu gốc', () => {
  it('tin khách: trùng lần đầu, đúng lần hai → hỏi lại một lần với chỉ dẫn rõ hơn', async () => {
    const ai = seqAi([{ lang: 'en', translation: ' hello  ' }, { lang: 'en', translation: 'Xin chào' }]);
    expect(await translateInbound('Hello', ai.fn)).toEqual({ lang: 'en', vietnamese: 'Xin chào' });
    expect(ai.systems).toHaveLength(2);
    expect(ai.systems[1]).toContain('không được chép lại câu gốc');
    expect(ai.systems[0]).toContain('Are you available?');
  });
  it('tin khách: trùng cả hai lần → không có bản dịch (đúng hai lần gọi)', async () => {
    const ai = seqAi([{ lang: 'en', translation: 'Zzz' }]);
    expect(await translateInbound('zzz', ai.fn)).toEqual({ lang: 'en', vietnamese: null });
    expect(ai.systems).toHaveLength(2);
  });
  it('tin khách dịch đúng ngay lần đầu: chỉ một lần gọi', async () => {
    const ai = seqAi([{ lang: 'en', translation: 'Cảm ơn' }]);
    await translateInbound('Thanks', ai.fn);
    expect(ai.systems).toHaveLength(1);
  });
  it('câu nhân viên gõ: trùng lần đầu (câu có dấu), đúng lần hai → dùng bản lần hai', async () => {
    const ai = seqAi([{ lang: 'en', translation: 'Dạ còn hàng ạ' }, { lang: 'en', translation: 'Yes, in stock' }]);
    expect(await translateOutbound('Dạ còn hàng ạ', [], 'en', ai.fn)).toEqual({ lang: 'en', text: 'Yes, in stock' });
    expect(ai.systems).toHaveLength(2);
  });
  it('câu nhân viên gõ: trùng cả hai lần → dịch hỏng, ném lỗi (không gửi)', async () => {
    const ai = seqAi([{ lang: 'en', translation: 'Dạ còn hàng ạ' }]);
    await expect(translateOutbound('Dạ còn hàng ạ', [], 'en', ai.fn)).rejects.toThrow();
    expect(ai.systems).toHaveLength(2);
  });
  it('câu nhân viên không có dấu tiếng Việt (ví dụ "OK"): trùng thì không coi là hỏng', async () => {
    const ai = seqAi([{ lang: 'en', translation: 'OK' }]);
    expect(await translateOutbound('OK', [], 'en', ai.fn)).toEqual({ lang: 'en', text: 'OK' });
    expect(ai.systems).toHaveLength(1);
  });
});

describe('chọn chữ gửi đi', () => {
  it('khách viết tiếng Anh: gửi bản dịch; ngôn ngữ khác: gửi nguyên văn câu đã gõ', () => {
    expect(chooseOutbound('Dạ còn hàng ạ', { lang: 'en', text: 'Yes, in stock' })).toEqual({ translated: true, text: 'Yes, in stock' });
    expect(chooseOutbound('Dạ còn hàng ạ', { lang: 'zh', text: '有货' })).toEqual({ translated: false, text: 'Dạ còn hàng ạ' });
    expect(chooseOutbound('Dạ còn hàng ạ', { lang: 'vi', text: 'Dạ còn hàng ạ' })).toEqual({ translated: false, text: 'Dạ còn hàng ạ' });
  });
  it('translateOutbound ném lỗi khi AI trả bản dịch rỗng', async () => {
    await expect(translateOutbound('x', [], 'en', fakeAi('en', ''))).rejects.toThrow();
  });
});

describe('Lark → WhatsApp: khách không viết tiếng Anh thì gửi nguyên văn', () => {
  const NOW = new Date('2026-12-10T12:00:00Z');
  const conv: TargetConv = { id: 50, page_id: 1, external_id: 'm:84901234567', customer_name: 'Lan', last_customer_at: NOW, account: 'wa_84901', channel_kind: 'whatsapp_qr', platform: 'whatsapp_qr' };
  const run = async (lang: string) => {
    const told: string[] = [];
    const d: ReplyDeps = {
      now: () => NOW,
      enabledPages: vi.fn(async () => [{ id: 1, name: 'A', defaultLang: 'en' as const }]),
      claim: vi.fn(async () => true),
      linkedConversation: vi.fn(async () => 50),
      latestConversation: vi.fn(async () => conv),
      conversationById: vi.fn(async () => conv),
      customerTexts: vi.fn(async () => ['你好']),
      translate: vi.fn(async () => ({ lang, text: 'BẢN DỊCH' })),
      deliver: vi.fn(async () => ({ ok: true as const })),
      tell: vi.fn(async (_o: string, t: string) => void told.push(t)),
    };
    const outcome = await handleLarkMessage({ eventId: 'e', messageId: 'om_1', openId: OPEN_ID, chatType: 'p2p', messageType: 'text', text: 'Dạ còn hàng ạ', parentId: 'om_fwd', rootId: '' }, d);
    return { d, told, outcome };
  };
  it('khách viết tiếng Trung: gửi đúng câu đã gõ, không kèm chú thích', async () => {
    const { d, told, outcome } = await run('zh');
    expect(outcome).toBe('sent');
    expect(d.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 50 }), 'Dạ còn hàng ạ', 'lark:om_1');
    expect(told[0]).toBe('Đã gửi cho Lan: Dạ còn hàng ạ');
  });
  it('khách viết tiếng Việt: cũng gửi nguyên văn', async () => {
    const { d } = await run('vi');
    expect(d.deliver).toHaveBeenCalledWith(expect.anything(), 'Dạ còn hàng ạ', 'lark:om_1');
  });
  it('khách viết tiếng Anh: gửi bản dịch, không có dòng "nguyên văn"', async () => {
    const { d, told } = await run('en');
    expect(d.deliver).toHaveBeenCalledWith(expect.anything(), 'BẢN DỊCH', 'lark:om_1');
    expect(told[0]).toBe('Đã gửi cho Lan: BẢN DỊCH');
  });
});

describe('lưu bản dịch tiếng Việt vào tin khách', () => {
  const page = { id: 1, name: 'A', platform: 'whatsapp_qr' };
  const conv = { id: 50, customer_name: 'John' };
  const m = { channel: 'whatsapp_qr', account: 'wa_1', conversationId: 'm:84901234567', messageId: 'ABC123', sender: 'customer', at: 'x', source: 'inbox', platform: 'whatsapp_qr', text: 'How much?', attachments: [], customerId: '84901234567', customerName: 'John', meta: {}, dedupeKey: 'k' } as unknown as InboundMessage;
  const mk = (over: Partial<ForwardDeps> = {}): ForwardDeps => ({
    loadSettings: vi.fn(async () => ({ enabled: true, recipient_open_id: OPEN_ID, default_lang: 'en' as const })),
    translate: vi.fn(async () => ({ lang: 'en', vietnamese: 'Giá bao nhiêu?' })),
    send: vi.fn(async () => 'om_out'),
    saveLink: vi.fn(async () => undefined),
    saveTranslation: vi.fn(async () => undefined),
    ...over,
  });
  it('có bản dịch: ghi vào đúng dòng tin, không gọi AI lần hai', async () => {
    const d = mk();
    expect(await forwardCustomerMessage({ page, conv, m, messageRowId: 777 }, d)).toBe(true);
    expect(d.saveTranslation).toHaveBeenCalledWith(777, 'Giá bao nhiêu?');
    expect(d.translate).toHaveBeenCalledTimes(1);
  });
  it('tin tiếng Trung hay tiếng Việt (không có bản dịch): không ghi gì', async () => {
    const d = mk({ translate: vi.fn(async () => ({ lang: 'zh', vietnamese: null })) });
    expect(await forwardCustomerMessage({ page, conv, m, messageRowId: 777 }, d)).toBe(true);
    expect(d.saveTranslation).not.toHaveBeenCalled();
  });
  it('ghi bản dịch lỗi: vẫn chuyển tin về Lark', async () => {
    const d = mk({ saveTranslation: vi.fn(async () => { throw new Error('db'); }) });
    expect(await forwardCustomerMessage({ page, conv, m, messageRowId: 777 }, d)).toBe(true);
    expect(d.send).toHaveBeenCalled();
  });
});

describe('anh nhắn thẳng từ khung soạn botHub', () => {
  const input: StaffDirectInput = { pageId: 32, platform: 'whatsapp_qr', conversationId: 9, userId: 1, text: 'Dạ còn hàng ạ' };
  const mk = (over: Partial<StaffDirectDeps> = {}): StaffDirectDeps => ({
    loadSettings: vi.fn(async () => ({ enabled: true, recipient_open_id: OPEN_ID, default_lang: 'en' as const })),
    userOpenId: vi.fn(async () => OPEN_ID),
    customerTexts: vi.fn(async () => ['How much?']),
    translate: vi.fn(async () => ({ lang: 'en', text: 'Yes, in stock' })),
    ...over,
  });
  it('đúng anh, gian bật, khách viết tiếng Anh: dịch sang tiếng Anh, giữ câu gốc', async () => {
    const d = mk();
    expect(await translateStaffDirect(input, d)).toEqual({ applies: true, translated: true, text: 'Yes, in stock', original: 'Dạ còn hàng ạ' });
    expect(d.translate).toHaveBeenCalledWith('Dạ còn hàng ạ', ['How much?'], 'en', expect.any(Object));
  });
  it('khách không viết tiếng Anh: thuộc diện nhưng gửi nguyên văn', async () => {
    const r = await translateStaffDirect(input, mk({ translate: vi.fn(async () => ({ lang: 'zh', text: '有货' })) }));
    expect(r).toEqual({ applies: true, translated: false, text: 'Dạ còn hàng ạ', original: 'Dạ còn hàng ạ' });
  });
  it('nhân viên khác ở gian đó: không dịch, không gọi AI', async () => {
    const d = mk({ userOpenId: vi.fn(async () => 'ou_nhanvien2') });
    expect(await translateStaffDirect(input, d)).toEqual({ applies: false });
    expect(d.translate).not.toHaveBeenCalled();
    const d2 = mk({ userOpenId: vi.fn(async () => null) });
    expect(await translateStaffDirect(input, d2)).toEqual({ applies: false });
    expect(d2.translate).not.toHaveBeenCalled();
  });
  it('gian không bật chuyển tin, hoặc không phải gian WhatsApp: không dịch', async () => {
    const off = mk({ loadSettings: vi.fn(async () => ({ enabled: false, recipient_open_id: '', default_lang: 'en' as const })) });
    expect(await translateStaffDirect(input, off)).toEqual({ applies: false });
    expect(off.translate).not.toHaveBeenCalled();
    const fb = mk();
    expect(await translateStaffDirect({ ...input, platform: 'facebook' }, fb)).toEqual({ applies: false });
    expect(fb.loadSettings).not.toHaveBeenCalled();
  });
  it('dịch hỏng: ném lỗi để không gửi gì', async () => {
    await expect(translateStaffDirect(input, mk({ translate: vi.fn(async () => { throw new Error('ai down'); }) }))).rejects.toThrow('ai down');
  });
});

describe('ảnh nhân viên gửi qua WhatsApp quét mã', () => {
  const file = (id: string, kind: 'image' | 'file' = 'image'): OutgoingFile => ({ id, kind, name: `${id}.jpg`, mime: 'image/jpeg', size: 10, sha256: 'a'.repeat(64), path: `x/${id}.jpg` } as OutgoingFile);
  /** Giao dịch giả: ghi lại các câu lệnh */
  const fakeTx = (atts: unknown) => {
    const q = vi.fn(async (sql: string) => (sql.startsWith('SELECT') ? { rows: [{ attachments: atts }] } : { rows: [] }));
    vi.mocked(withTx).mockImplementation((async (fn: (c: unknown) => unknown) => fn({ query: q })) as never);
    return q;
  };
  it('mã trả về đủ: tin chuyển sang mediaId, bỏ file_id, xoá dòng tệp và tệp trên đĩa', async () => {
    const q = fakeTx([{ type: 'image', file_id: 'f1', name: 'a.jpg' }, { type: 'file', file_id: 'f2', name: 'b.pdf' }]);
    const remove = vi.fn(async () => undefined);
    expect(await adoptSentMedia(5, [file('f1'), file('f2', 'file')], ['WAID123456', null], remove)).toBe(1);
    const upd = q.mock.calls.find(([sql]) => String(sql).startsWith('UPDATE'))!;
    const json = JSON.parse((upd as unknown as [string, unknown[]])[1]![1] as string);
    expect(json[0]).toEqual({ type: 'image', name: 'a.jpg', mediaId: 'WAID123456' });
    expect(json[1]).toEqual({ type: 'file', file_id: 'f2', name: 'b.pdf' });
    const del = q.mock.calls.find(([sql]) => String(sql).startsWith('DELETE'))!;
    expect((del as unknown as [string, unknown[]])[1]![0]).toEqual(['f1']);
    expect(remove).toHaveBeenCalledWith([expect.objectContaining({ id: 'f1' })]);
  });
  it('cầu nối không trả mã, hoặc tin vừa bị sửa: giữ bản trên máy chủ, không xoá gì', async () => {
    const remove = vi.fn(async () => undefined);
    vi.mocked(withTx).mockClear();
    expect(await adoptSentMedia(5, [file('f1')], [null], remove)).toBe(0);
    expect(withTx).not.toHaveBeenCalled();
    fakeTx([{ type: 'image', file_id: 'khac' }]);
    expect(await adoptSentMedia(5, [file('f1')], ['WAID123456'], remove)).toBe(0);
    expect(remove).toHaveBeenCalledWith([]);
  });
  it('đọc attachment_media_ids từ cầu nối: đúng số phần tử và mã hợp lệ mới nhận', () => {
    expect(attachmentMediaIdsOf(['3EB0ABCDEF', null], 2)).toEqual(['3EB0ABCDEF', null]);
    expect(attachmentMediaIdsOf(['3EB0ABCDEF'], 2)).toBeNull();
    expect(attachmentMediaIdsOf(['../etc'], 1)).toBeNull();
    expect(attachmentMediaIdsOf(undefined, 1)).toBeNull();
    expect(attachmentMediaIdsOf(['3EB0ABCDEF'], 0)).toBeNull();
  });
});
