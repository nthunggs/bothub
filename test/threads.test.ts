// Kênh Threads: phân loại lỗi, đọc danh sách (bỏ bài là câu trả lời, phân trang), đăng câu trả lời hai bước (thử lại khi khung chứa chưa sẵn),
// xếp câu trả lời vào hội thoại, mã hội thoại → câu được trả lời, chữ ký signed_request khi gỡ app. Threads giả qua fetch, không gọi mạng.
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', async (orig) => ({ ...(await orig<typeof import('../src/db/index.js')>()), one: async () => null, query: async () => [] }));
import { classifyThreadsError, createReplyContainer, listConversation, listMyThreads, publishContainer, threadsAuthUrl, THREADS_SCOPES, ThreadsError, type ThreadsReply } from '../src/channels/threads/api.js';
import { isThreadsMention, threadsReply, threadsReplyTarget } from '../src/channels/threads/actions.js';
import { placeReplies } from '../src/inbox/threads-sync.js';
import { parseSignedRequest } from '../src/server/api/threads-channel.js';
import { replyTextLimit, sendErrorNote } from '../src/inbox/send.js';

const jres = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fake(handler: (u: URL, method: string, body: URLSearchParams | null) => Response) {
  const calls: { url: URL; method: string; body: URLSearchParams | null }[] = [];
  const fn = (async (url: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const body = typeof init.body === 'string' ? new URLSearchParams(init.body) : null;
    const method = init.method ?? 'GET';
    calls.push({ url: u, method, body });
    return handler(u, method, body);
  }) as typeof fetch;
  return { fn, calls };
}

const reply = (id: string, repliedTo: string, extra: Partial<ThreadsReply> = {}): ThreadsReply => ({
  id, text: `câu ${id}`, username: `u${id}`, timestamp: '2026-12-08T10:00:00+0000', repliedTo, rootPost: 'P', ownedByMe: false, hidden: false, permalink: null, mediaType: 'TEXT_POST', ...extra,
});

describe('lỗi Threads', () => {
  it('190 là hết quyền, 10/200 là thiếu quyền, 4/17/613 là giới hạn, 100 là yêu cầu sai, còn lại là tạm thời', () => {
    expect(classifyThreadsError(400, 190)).toBe('auth');
    expect(classifyThreadsError(400, 10)).toBe('permission');
    expect(classifyThreadsError(403, 200)).toBe('permission');
    expect(classifyThreadsError(400, 4)).toBe('rate_limit');
    expect(classifyThreadsError(429, undefined)).toBe('rate_limit');
    expect(classifyThreadsError(400, 100)).toBe('invalid');
    expect(classifyThreadsError(404, undefined)).toBe('not_found');
    expect(classifyThreadsError(500, 1)).toBe('temporary');
  });
  it('mỗi mã lỗi gửi có lời báo cho nhân viên, không rơi về "gửi lỗi: …"', () => {
    for (const k of ['threads_not_connected', 'threads_auth', 'threads_permission', 'threads_rate_limit', 'threads_not_found', 'threads_invalid', 'threads_too_long', 'threads_unreachable', 'threads_temporary']) {
      expect(sendErrorNote(k)).not.toMatch(/^gửi lỗi/);
    }
  });
});

describe('đăng nhập Threads', () => {
  it('URL đăng nhập xin đủ quyền đọc, trả lời, ẩn, nhắc tên, kèm state và địa chỉ chuyển hướng', () => {
    const u = new URL(threadsAuthUrl('st4te', { id: '123456', secret: 's' }));
    expect(u.origin + u.pathname).toBe('https://threads.net/oauth/authorize');
    expect(u.searchParams.get('state')).toBe('st4te');
    expect(u.searchParams.get('client_id')).toBe('123456');
    expect(u.searchParams.get('redirect_uri')).toMatch(/\/api\/channels\/threads\/callback$/);
    expect(u.searchParams.get('scope')!.split(',')).toEqual(THREADS_SCOPES);
    expect(THREADS_SCOPES).toEqual(expect.arrayContaining(['threads_read_replies', 'threads_manage_replies', 'threads_manage_mentions']));
  });
});

describe('đọc Threads', () => {
  it('bài của mình: bỏ câu trả lời, đọc trang sau theo con trỏ', async () => {
    const f = fake((u) => {
      if (!u.searchParams.get('after')) return jres(200, { data: [{ id: '1', text: 'bài', timestamp: 't1', is_reply: false }, { id: '2', text: 'câu trả lời', timestamp: 't2', is_reply: true }], paging: { cursors: { after: 'c2' }, next: 'x' } });
      return jres(200, { data: [{ id: '3', text: 'bài 2', timestamp: 't3' }], paging: {} });
    });
    const posts = await listMyThreads('tok', 1000, { fetchFn: f.fn });
    expect(posts.map((p) => p.id)).toEqual(['1', '3']);
    expect(f.calls[0]!.url.pathname).toBe('/v1.0/me/threads');
    expect(f.calls[0]!.url.searchParams.get('since')).toBe('1000');
    expect(f.calls[1]!.url.searchParams.get('after')).toBe('c2');
  });
  it('câu trả lời dưới bài: đọc cha, chủ sở hữu, trạng thái ẩn', async () => {
    const f = fake(() => jres(200, { data: [{ id: 'R1', text: 'hỏi', username: 'khach', timestamp: 't', replied_to: { id: 'P' }, root_post: { id: 'P' }, is_reply_owned_by_me: false, hide_status: 'HIDDEN' }] }));
    const [r] = await listConversation('tok', 'P', { fetchFn: f.fn });
    expect(r).toMatchObject({ id: 'R1', repliedTo: 'P', ownedByMe: false, hidden: true, username: 'khach' });
    expect(f.calls[0]!.url.pathname).toBe('/v1.0/P/conversation');
  });
  it('lỗi quyền ném ThreadsError mã permission', async () => {
    const f = fake(() => jres(400, { error: { message: 'x', code: 10 } }));
    await expect(listConversation('tok', 'P', { fetchFn: f.fn })).rejects.toMatchObject({ code: 'permission' });
  });
});

describe('đăng câu trả lời', () => {
  it('tạo khung chứa TEXT gắn reply_to_id rồi đăng; khung chưa sẵn thì thử lại', async () => {
    let publishTries = 0;
    const f = fake((u) => {
      if (u.pathname.endsWith('/threads')) return jres(200, { id: 'BOX1' });
      publishTries++;
      return publishTries < 2 ? jres(400, { error: { message: 'not ready', code: 100 } }) : jres(200, { id: 'PUB1' });
    });
    const box = await createReplyContainer('tok', 'U1', 'R9', 'cảm ơn', { fetchFn: f.fn });
    expect(box).toBe('BOX1');
    expect(f.calls[0]!.body!.get('reply_to_id')).toBe('R9');
    expect(f.calls[0]!.body!.get('media_type')).toBe('TEXT');
    expect(await publishContainer('tok', 'U1', box, { fetchFn: f.fn, waitMs: 1 })).toBe('PUB1');
    expect(f.calls.filter((c) => c.url.pathname.endsWith('/threads_publish'))).toHaveLength(2);
  });
  it('đăng lỗi quyền thì dừng ngay, không thử lại', async () => {
    const f = fake(() => jres(400, { error: { message: 'no', code: 10 } }));
    await expect(publishContainer('tok', 'U1', 'B', { fetchFn: f.fn, waitMs: 1 })).rejects.toBeInstanceOf(ThreadsError);
    expect(f.calls).toHaveLength(1);
  });
  it('mã hội thoại → câu được trả lời; nhắc tên nhận ra theo tiền tố', () => {
    expect(threadsReplyTarget('c:17890')).toBe('17890');
    expect(threadsReplyTarget('n:555')).toBe('555');
    expect(threadsReplyTarget('m:1')).toBeNull();
    expect(isThreadsMention('n:555')).toBe(true);
    expect(isThreadsMention('c:555')).toBe(false);
  });
  it('quá 500 ký tự thì từ chối trước khi gọi Threads; giới hạn ô soạn của kênh Threads là 500', async () => {
    expect(replyTextLimit('threads', 'threads')).toBe(500);
    const r = await threadsReply({ account: 'U1', conversationExternalId: 'c:1', text: 'a'.repeat(501) });
    expect(r).toMatchObject({ ok: false, error: 'threads_too_long', unknownOutcome: false });
  });
  it('chưa nối tài khoản thì báo threads_not_connected, không gọi mạng', async () => {
    const r = await threadsReply({ account: 'U1', conversationExternalId: 'c:1', text: 'chào' });
    expect(r).toMatchObject({ ok: false, error: 'threads_not_connected' });
  });
});

describe('xếp câu trả lời vào hội thoại', () => {
  it('mỗi câu cấp 1 của khách là một hội thoại, câu con theo về hội thoại của câu gốc', () => {
    const out = placeReplies('P', [reply('A', 'P'), reply('B', 'A'), reply('C', 'B'), reply('D', 'P')]);
    expect(out.map((p) => [p.reply.id, p.conversationId])).toEqual([['A', 'c:A'], ['B', 'c:A'], ['C', 'c:A'], ['D', 'c:D']]);
    expect(out[1]!.rootAuthor).toBe('uA');
  });
  it('câu trả lời của mình dưới câu khách vào cùng hội thoại (tin nhân viên)', () => {
    const out = placeReplies('P', [reply('A', 'P'), reply('ME', 'A', { ownedByMe: true })]);
    expect(out.map((p) => p.conversationId)).toEqual(['c:A', 'c:A']);
  });
  it('chuỗi nối bài của chính mình không thành hội thoại; khách trả lời dưới phần nối thì thành hội thoại riêng', () => {
    const out = placeReplies('P', [reply('S1', 'P', { ownedByMe: true }), reply('S2', 'S1', { ownedByMe: true }), reply('K', 'S2'), reply('ME', 'K', { ownedByMe: true })]);
    expect(out.map((p) => [p.reply.id, p.conversationId])).toEqual([['K', 'c:K'], ['ME', 'c:K']]);
  });
  it('cha không có trong danh sách: lấy câu cao nhất còn thấy', () => {
    const out = placeReplies('P', [reply('X', 'MISSING')]);
    expect(out[0]!.conversationId).toBe('c:X');
  });
});

describe('signed_request khi gỡ app', () => {
  const sign = (payload: object, secret: string) => {
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${createHmac('sha256', secret).update(p).digest('base64url')}.${p}`;
  };
  it('đúng chữ ký thì ra mã người dùng; sai chữ ký, sai thuật toán, mã lạ thì null', () => {
    expect(parseSignedRequest(sign({ user_id: '1789', algorithm: 'HMAC-SHA256' }, 'sec'), 'sec')).toEqual({ userId: '1789' });
    expect(parseSignedRequest(sign({ user_id: '1789' }, 'khac'), 'sec')).toBeNull();
    expect(parseSignedRequest(sign({ user_id: '1789', algorithm: 'MD5' }, 'sec'), 'sec')).toBeNull();
    expect(parseSignedRequest(sign({ user_id: 'abc' }, 'sec'), 'sec')).toBeNull();
    expect(parseSignedRequest('khong-hop-le', 'sec')).toBeNull();
  });
});
