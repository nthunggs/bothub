// Thẻ Human Agent: chọn kiểu gửi cho tin nhân viên, thân JSON gửi Meta, lỗi Meta, hạn trả lời khớp giữa máy chủ và web, cài đặt chỉ Quản trị sửa.
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));

import { metaReply, type MetaFile } from '../src/channels/meta/send.js';
import { chooseHumanAgent, humanAgentError } from '../src/inbox/human-agent.js';
import { DUE_SOON_HOURS, dueSoonSql, dueSql, HUMAN_AGENT_PLATFORMS, HUMAN_AGENT_WINDOW_HOURS, REPLY_WINDOW_HOURS } from '../src/inbox/reply-window.js';
import { sendErrorNote } from '../src/inbox/send.js';
import { SETTINGS } from '../src/server/pk-settings/registry.js';
import { HUMAN_AGENT_PLATFORMS as WEB_PLATFORMS, HUMAN_AGENT_WINDOW_HOURS as WEB_HOURS, staffWindowHours, staffWindowState } from '../web/src/pages/inbox/platform.js';
import { replyWindowNoteText } from '../web/src/pk/conversation/reply-window-note.js';

const NOW = new Date('2026-12-08T03:00:00.000Z');
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const base = { platform: 'facebook', conversationExternalId: 'm:psid-1', enabled: true, now: NOW };

describe('chọn kiểu gửi cho tin nhân viên', () => {
  it('trong 24 giờ giữ RESPONSE, kể cả khi gian bật', () => {
    expect(chooseHumanAgent({ ...base, lastCustomerAt: ago(23.9) })).toBe('response');
    expect(chooseHumanAgent({ ...base, lastCustomerAt: ago(24) })).toBe('response');
  });
  it('từ 24 giờ tới 7 ngày, gian bật: dùng thẻ Human Agent, cả Messenger và Instagram', () => {
    expect(chooseHumanAgent({ ...base, lastCustomerAt: ago(24.1) })).toBe('human_agent');
    expect(chooseHumanAgent({ ...base, platform: 'instagram', lastCustomerAt: ago(48) })).toBe('human_agent');
    expect(chooseHumanAgent({ ...base, lastCustomerAt: ago(168) })).toBe('human_agent');
  });
  it('gian tắt: như hiện tại, không bao giờ gắn thẻ', () => {
    expect(chooseHumanAgent({ ...base, enabled: false, lastCustomerAt: ago(48) })).toBe('response');
    expect(chooseHumanAgent({ ...base, enabled: false, lastCustomerAt: ago(500) })).toBe('response');
  });
  it('quá 7 ngày: dừng, không gọi Meta', () => {
    expect(chooseHumanAgent({ ...base, lastCustomerAt: ago(168.1) })).toBe('outside');
  });
  it('bình luận, sàn khác, chưa có tin khách: không áp dụng', () => {
    expect(chooseHumanAgent({ ...base, conversationExternalId: 'c:111_222', lastCustomerAt: ago(48) })).toBe('response');
    expect(chooseHumanAgent({ ...base, platform: 'whatsapp', lastCustomerAt: ago(48) })).toBe('response');
    expect(chooseHumanAgent({ ...base, platform: 'zalo_oa', lastCustomerAt: ago(48) })).toBe('response');
    expect(chooseHumanAgent({ ...base, lastCustomerAt: null })).toBe('response');
  });
});

describe('thân gửi Meta', () => {
  const cred = { token: 'page-token', facebookPageId: '555' };
  const okFetch = () => vi.fn(async () => new Response(JSON.stringify({ message_id: 'm_1' }))) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const req = (over: Record<string, unknown> = {}) => ({ platform: 'facebook', account: 'acc', conversationExternalId: 'm:psid-1', text: 'Dạ còn ạ', ...over });
  const run = (r: Record<string, unknown>, f = okFetch()) => metaReply(req(r), { credentialFor: async () => cred, fetchFn: f }).then(() => f);
  const jsonBody = (f: ReturnType<typeof vi.fn>, i = 0) => JSON.parse(String((f.mock.calls[i]![1] as RequestInit).body));
  const file = (): MetaFile => {
    const data = Buffer.from('%PDF-1.7\nbao gia\n', 'latin1');
    return { kind: 'file', name: 'bao-gia.pdf', mime: 'application/pdf', size: data.length, stream: () => Readable.from([data]) };
  };

  it('Messenger tin chữ: MESSAGE_TAG + HUMAN_AGENT', async () => {
    const f = await run({ humanAgent: true });
    expect(jsonBody(f)).toEqual({ recipient: { id: 'psid-1' }, messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', message: { text: 'Dạ còn ạ' } });
  });
  it('Instagram tin chữ: MESSAGE_TAG + HUMAN_AGENT', async () => {
    const f = await run({ platform: 'instagram', humanAgent: true });
    expect(jsonBody(f)).toMatchObject({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', message: { text: 'Dạ còn ạ' } });
  });
  it('Messenger kèm tệp: cả tin chữ và phần tải tệp đều mang thẻ', async () => {
    const f = await run({ humanAgent: true, files: [file()] });
    expect(f).toHaveBeenCalledTimes(2);
    expect(jsonBody(f, 0)).toMatchObject({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
    const raw = Buffer.from(await new Response((f.mock.calls[1]![1] as RequestInit).body as ReadableStream, { headers: { 'content-type': 'x' } }).arrayBuffer()).toString('latin1');
    expect(raw).toContain('name="messaging_type"\r\n\r\nMESSAGE_TAG');
    expect(raw).toContain('name="tag"\r\n\r\nHUMAN_AGENT');
  });
  it('nhãn dán gửi bằng thẻ vẫn là JSON hợp lệ, giữ nguyên mã số lớn', async () => {
    const f = await run({ humanAgent: true, text: '', stickerId: '369239263222822' });
    const raw = String((f.mock.calls[0]![1] as RequestInit).body);
    expect(raw).toContain('"sticker_id":369239263222822');
    expect(JSON.parse(raw)).toMatchObject({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  });
  it('không đặt humanAgent: RESPONSE, không có thẻ (tin chữ, tệp, nhãn dán)', async () => {
    for (const r of [{}, { files: [file()] }, { text: '', stickerId: '369239263222822' }]) {
      const f = await run(r);
      expect(String((f.mock.calls[0]![1] as RequestInit).body)).not.toContain('HUMAN_AGENT');
      if (!('files' in r)) expect(jsonBody(f).messaging_type).toBe('RESPONSE');
    }
  });
  it('tin hàng loạt UPDATE không gắn thẻ', async () => {
    const f = await run({ messagingType: 'UPDATE' });
    expect(jsonBody(f)).toEqual({ recipient: { id: 'psid-1' }, messaging_type: 'UPDATE', message: { text: 'Dạ còn ạ' } });
  });
  it('trả lời bình luận không có thẻ', async () => {
    const f = await run({ conversationExternalId: 'c:111_222', humanAgent: true });
    expect(String((f.mock.calls[0]![1] as RequestInit).body)).not.toContain('HUMAN_AGENT');
  });
});

describe('lỗi Meta khi gửi bằng thẻ', () => {
  const cred = { token: 'page-token', facebookPageId: '555' };
  const fail = (code: number, sub?: number) => vi.fn(async () => new Response(JSON.stringify({ error: { code, error_subcode: sub, message: 'x' } }), { status: 400 })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const send = (f: typeof fetch, humanAgent: boolean) => metaReply({ platform: 'facebook', account: 'acc', conversationExternalId: 'm:p', text: 'a', ...(humanAgent ? { humanAgent: true } : {}) }, { credentialFor: async () => cred, fetchFn: f });

  it('app chưa có quyền thẻ: lỗi riêng, chắc chắn chưa gửi, đúng một lời gọi (không thử lại bằng RESPONSE)', async () => {
    for (const [code, sub] of [[10, undefined], [200, undefined], [10, 2018065]] as const) {
      const f = fail(code, sub);
      expect(await send(f, true)).toEqual({ ok: false, error: 'meta_human_agent_denied', retryable: false, unknownOutcome: false });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
  it('Meta báo ngoài cửa sổ khi đã gắn thẻ: quá 7 ngày', async () => {
    expect(await send(fail(10, 2018278), true)).toMatchObject({ error: 'meta_outside_human_window', retryable: false, unknownOutcome: false });
  });
  it('không gắn thẻ thì lỗi giữ như cũ', async () => {
    expect(await send(fail(10, 2018278), false)).toMatchObject({ error: 'meta_outside_window' });
    expect(await send(fail(200), false)).toMatchObject({ error: 'meta_permission' });
  });
  it('lỗi tạm thời vẫn là không rõ kết quả, không bị đổi thành bị từ chối', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ error: { code: 2 } }), { status: 500 })) as unknown as typeof fetch;
    expect(await send(f, true)).toMatchObject({ error: 'meta_temporary', unknownOutcome: true });
    expect(humanAgentError('meta_100')).toBe('meta_100');
  });
  it('lời báo cho nhân viên', () => {
    expect(sendErrorNote('meta_outside_human_window')).toContain('Quá 7 ngày từ tin cuối của khách');
    expect(sendErrorNote('meta_human_agent_denied')).toContain('Human Agent');
  });
});

describe('hạn trả lời khớp giữa máy chủ và web', () => {
  it('hằng số giống nhau', () => {
    expect(WEB_HOURS).toBe(HUMAN_AGENT_WINDOW_HOURS);
    expect([...WEB_PLATFORMS]).toEqual([...HUMAN_AGENT_PLATFORMS]);
  });
  it('gian tắt: web dùng đúng số giờ từng sàn như bảng của máy chủ', () => {
    for (const p of ['shopee', 'facebook', 'instagram', 'zalo_oa', 'whatsapp', 'tiktok', 'khac']) {
      expect(staffWindowHours(p, 'm:1', false), p).toBe(REPLY_WINDOW_HOURS[p] ?? null);
    }
  });
  it('gian bật: tin nhắn Messenger/Instagram 7 ngày ở web và trong SQL; bình luận và sàn khác không đổi', () => {
    expect(staffWindowHours('facebook', 'm:1', true)).toBe(168);
    expect(staffWindowHours('instagram', 'm:1', true)).toBe(168);
    expect(staffWindowHours('facebook', 'c:1_2', true)).toBe(24);
    expect(staffWindowHours('whatsapp', 'm:1', true)).toBe(24);
    for (const sql of [dueSql('c', 'p'), dueSoonSql('c', 'p')]) {
      expect(sql).toContain(`THEN ${HUMAN_AGENT_WINDOW_HOURS} ELSE`);
      expect(sql).toContain("p.platform IN ('facebook','instagram')");
      expect(sql).toContain("c.external_id LIKE 'm:%'");
      expect(sql).toContain("hs.key = 'human_agent_reply'");
      for (const [platform, hours] of Object.entries(REPLY_WINDOW_HOURS)) expect(sql).toContain(`WHEN '${platform}' THEN ${hours}`);
      expect(sql).not.toContain('$');
    }
    expect(dueSql('c', 'p')).toContain(`- ${DUE_SOON_HOURS}`);
  });
  it('khung chat: gian tắt không hiện dòng nào; gian bật hiện hạn, ghi thẻ khi quá 24 giờ', () => {
    const now = NOW.getTime();
    const conv = (hours: number, on: boolean) => ({ platform: 'facebook', external_id: 'm:1', last_customer_at: ago(hours), human_agent_reply: on });
    expect(replyWindowNoteText(conv(48, false), now)).toBeNull();
    expect(replyWindowNoteText(conv(2, true), now)).toBe('Hạn trả lời còn 6 ngày 22 giờ');
    expect(replyWindowNoteText(conv(48, true), now)).toBe('Hạn trả lời còn 5 ngày · đang gửi bằng thẻ Human Agent');
    expect(replyWindowNoteText(conv(200, true), now)).toContain('quá 7 ngày');
    expect(replyWindowNoteText({ ...conv(48, true), external_id: 'c:1_2' }, now)).toBeNull();
    expect(replyWindowNoteText({ ...conv(48, true), platform: 'shopee' }, now)).toBeNull();
    expect(staffWindowState({ platform: 'facebook', external_id: 'm:1', last_customer_at: ago(30) }, true, now)).toMatchObject({ viaHumanAgent: true });
    expect(staffWindowState({ platform: 'facebook', external_id: 'm:1', last_customer_at: ago(30) }, false, now)).toMatchObject({ viaHumanAgent: false });
  });
});

describe('cài đặt human_agent_reply', () => {
  it('mặc định tắt, thuộc Cài đặt chung, chỉ Quản trị sửa', () => {
    const d = SETTINGS.human_agent_reply;
    expect(d.default).toBe(false);
    expect(d.group).toBe('general');
    expect(d.minRole).toBe('admin');
    expect(d.supported).toBe(true);
    expect(d.label).toBe('Nhân viên trả lời trong 7 ngày (thẻ Human Agent của Meta)');
    expect(d.schema.safeParse('true').success).toBe(false);
  });
});
