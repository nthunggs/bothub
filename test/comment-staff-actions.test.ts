// Nút "Thích", "Nhắn riêng" trên bình luận khách: luật hiện nút ở giao diện, luật phía máy chủ, lời báo lỗi, lời gọi Graph thích / bỏ thích.
// Route trên Postgres thật: test/db/comment-staff-actions.int.test.ts
import { describe, expect, it, vi } from 'vitest';
import { metaLikeComment } from '../src/channels/meta/comment-actions.js';
import { ALREADY_REPLIED, canLikeComment, commentActionNote, isMetaComment, privateReplyMax, withinPrivateReplyWindow } from '../src/inbox/comment-staff.js';
import { commentActionsFor, commentBarPinned, privateReplyState } from '../web/src/pk/conversation/comment-actions';
import { autoKindLabel } from '../web/src/pk/conversation/message-view';

const DAY = 86_400_000;

describe('giao diện: nút nào hiện trên tin nào', () => {
  const conv = (platform: string, source: 'inbox' | 'comment' = 'comment', channel_kind = 'meta') => ({ platform, source, channel_kind });
  const cmt = { id: 5, sender: 'customer' as const, comment_id: '111_222' };
  it('bình luận Facebook: Thích và Nhắn riêng', () => {
    expect(commentActionsFor(conv('facebook'), cmt)).toEqual({ like: true, privateReply: true, moderate: true, remove: true });
  });
  it('bình luận Instagram: chỉ Nhắn riêng (Instagram không cho page thích bình luận)', () => {
    expect(commentActionsFor(conv('instagram'), cmt)).toEqual({ like: false, privateReply: true, moderate: true, remove: true });
  });
  it('bình luận TikTok, sàn, Zalo, tin nhắn thường: không có nút', () => {
    const none = { like: false, privateReply: false, moderate: false, remove: false };
    expect(commentActionsFor(conv('tiktok', 'comment', 'tiktok'), cmt)).toEqual(none);
    expect(commentActionsFor(conv('shopee', 'inbox', 'shopee'), cmt)).toEqual(none);
    expect(commentActionsFor(conv('zalo_oa', 'inbox', 'bridge'), cmt)).toEqual(none);
    expect(commentActionsFor(conv('facebook', 'inbox'), cmt)).toEqual(none);
  });
  it('Threads: chỉ câu trả lời gốc có nút Ẩn; câu con và lần nhắc tên không có nút; không có Xoá, Thích, Nhắn riêng', () => {
    const th = (external_id: string) => ({ platform: 'threads', source: 'comment' as const, channel_kind: 'threads', external_id });
    const none = { like: false, privateReply: false, moderate: false, remove: false };
    expect(commentActionsFor(th('c:111_222'), cmt)).toEqual({ like: false, privateReply: false, moderate: true, remove: false });
    expect(commentActionsFor(th('c:999'), cmt)).toEqual(none);
    expect(commentActionsFor(th('n:111_222'), cmt)).toEqual(none);
  });
  it('tin của page, bản tạm đang gửi, tin thiếu mã bình luận: không có nút', () => {
    const none = { like: false, privateReply: false, moderate: false, remove: false };
    expect(commentActionsFor(conv('facebook'), { ...cmt, sender: 'staff' })).toEqual(none);
    expect(commentActionsFor(conv('facebook'), { ...cmt, sender: 'bot' })).toEqual(none);
    expect(commentActionsFor(conv('facebook'), { ...cmt, id: -3 })).toEqual(none);
    expect(commentActionsFor(conv('facebook'), { ...cmt, comment_id: null })).toEqual(none);
  });
  it('trạng thái Nhắn riêng: còn nhắn, đã nhắn (giữ dù quá 7 ngày), quá 7 ngày', () => {
    const now = new Date('2026-12-03T14:00:00Z');
    const at = (ms: number) => new Date(now.getTime() - ms).toISOString();
    expect(privateReplyState({ at: at(6 * DAY), private_replied_at: null }, now)).toBe('open');
    expect(privateReplyState({ at: at(8 * DAY), private_replied_at: null }, now)).toBe('expired');
    expect(privateReplyState({ at: at(8 * DAY), private_replied_at: at(7 * DAY) }, now)).toBe('sent');
  });
  it('hàng nút luôn hiện khi đã thích hoặc đã nhắn riêng; còn lại chỉ hiện khi rê chuột', () => {
    expect(commentBarPinned({ comment_liked: true, private_replied_at: null })).toBe(true);
    expect(commentBarPinned({ comment_liked: false, private_replied_at: '2026-12-03T10:00:00Z' })).toBe(true);
    expect(commentBarPinned({ comment_liked: false, private_replied_at: null })).toBe(false);
  });
  it('nhãn bong bóng: nhắn riêng bằng tay không ghi "theo luật"', () => {
    expect(autoKindLabel({ kind: 'private_reply', sender: 'bot' })).toBe('Nhắn riêng theo luật bình luận');
    expect(autoKindLabel({ kind: 'private_reply', sender: 'staff' })).toContain('Messenger/Instagram');
    expect(autoKindLabel({ kind: null, sender: 'staff' })).toBeNull();
  });
});

describe('máy chủ: luật bình luận cho nhân viên', () => {
  it('chỉ hội thoại bình luận Facebook, Instagram qua Meta', () => {
    expect(isMetaComment({ channel_kind: 'meta', platform: 'facebook', external_id: 'c:1_2' })).toBe(true);
    expect(isMetaComment({ channel_kind: 'meta', platform: 'instagram', external_id: 'c:77' })).toBe(true);
    expect(isMetaComment({ channel_kind: 'meta', platform: 'facebook', external_id: 'm:psid' })).toBe(false);
    expect(isMetaComment({ channel_kind: 'meta', platform: 'whatsapp', external_id: 'c:1' })).toBe(false);
    expect(isMetaComment({ channel_kind: 'tiktok', platform: 'tiktok', external_id: 'c:1' })).toBe(false);
    expect(canLikeComment('facebook')).toBe(true);
    expect(canLikeComment('instagram')).toBe(false);
  });
  it('giới hạn chữ và hạn 7 ngày', () => {
    expect(privateReplyMax('instagram')).toBe(1000);
    expect(privateReplyMax('facebook')).toBe(2000);
    const now = new Date('2026-12-03T14:00:00Z');
    expect(withinPrivateReplyWindow(new Date(now.getTime() - 7 * DAY + 1000), now)).toBe(true);
    expect(withinPrivateReplyWindow(new Date(now.getTime() - 7 * DAY - 1000), now)).toBe(false);
  });
  it('lời báo lỗi: thiếu quyền nói rõ quyền nào; đã nhắn riêng, quá hạn, lỗi khác', () => {
    expect(commentActionNote('meta_permission', 'like')).toMatch(/^Page chưa cấp quyền .*pages_manage_engagement/);
    expect(commentActionNote('meta_permission', 'private_reply')).toMatch(/^Page chưa cấp quyền .*pages_messaging/);
    expect(commentActionNote(ALREADY_REPLIED, 'private_reply')).toContain('đã được nhắn riêng');
    expect(commentActionNote('meta_outside_window', 'private_reply')).toContain('7 ngày');
    expect(commentActionNote('meta_rate_limit', 'like')).toMatch(/^Meta đang giới hạn/);
    expect(commentActionNote('outcome_unknown', 'like')).toContain('bấm lại');
  });
});

describe('gọi Meta thích bình luận', () => {
  const deps = (fetchFn: ReturnType<typeof vi.fn>) => ({ credentialFor: async () => ({ token: 'tok', facebookPageId: 'fbpage' }), fetchFn: fetchFn as unknown as typeof fetch });
  it('thích: POST /{bình luận}/likes; bỏ thích: DELETE; không gửi thân', async () => {
    const f = vi.fn(async (_u: unknown, _i?: unknown) => new Response(JSON.stringify({ success: true }), { status: 200 }));
    expect(await metaLikeComment('acc', '111_222', true, deps(f))).toEqual({ ok: true, messageId: '' });
    expect(await metaLikeComment('acc', '111_222', false, deps(f))).toEqual({ ok: true, messageId: '' });
    const [like, unlike] = f.mock.calls.map((c) => ({ url: String(c[0]), init: c[1] as RequestInit & { headers: Record<string, string> } }));
    expect(like!.url).toMatch(/\/111_222\/likes$/);
    expect(like!.init.method).toBe('POST');
    expect(unlike!.init.method).toBe('DELETE');
    expect(like!.init.body).toBeUndefined();
    expect(like!.init.headers.Authorization).toBe('Bearer tok');
  });
  it('Meta báo thiếu quyền (mã 200, 10): lỗi meta_permission', async () => {
    for (const code of [200, 10]) {
      const f = vi.fn(async () => new Response(JSON.stringify({ error: { code } }), { status: 403 }));
      expect(await metaLikeComment('acc', '1_2', true, deps(f))).toMatchObject({ ok: false, error: 'meta_permission', retryable: false });
    }
  });
});
