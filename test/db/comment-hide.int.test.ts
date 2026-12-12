// Tự ẩn, hiện lại, ẩn/hiện hàng loạt bình luận, tự thích khi trả lời và nguồn đường dẫn m.me, chạy trên Postgres thật (bản tạm tự dựng)
// với Meta giả truyền vào. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CommentActionResult } from '../../src/channels/meta/comment-actions.js';
import type { HideApi } from '../../src/inbox/comment-hide.js';
import type { InboundMessage } from '../../src/inbox/types.js';

function findPgBin(): string | null {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter)];
  for (const root of ['/opt/homebrew/opt', '/usr/local/opt']) {
    if (existsSync(root)) for (const d of readdirSync(root)) if (d.startsWith('postgresql')) dirs.push(path.join(root, d, 'bin'));
  }
  if (existsSync('/usr/lib/postgresql')) for (const v of readdirSync('/usr/lib/postgresql')) dirs.push(path.join('/usr/lib/postgresql', v, 'bin'));
  return dirs.find((d) => d && ['initdb', 'pg_ctl', 'postgres'].every((b) => existsSync(path.join(d, b)))) ?? null;
}
const bin = findPgBin();
if (!bin) console.warn('[test:db] BỎ QUA: không tìm thấy initdb/pg_ctl/postgres trên máy.');

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let hide: typeof import('../../src/inbox/comment-hide.js');
let like: typeof import('../../src/inbox/comment-auto-like.js');
let repo: typeof import('../../src/inbox/repo.js');

const ok: CommentActionResult = { ok: true, messageId: 'x' };
const fail: CommentActionResult = { ok: false, error: 'meta_permission', retryable: false, unknownOutcome: false };
/** Meta giả: ghi lại lời gọi; `results` trả lần lượt, hết thì thành công. */
function fakeApi(results: CommentActionResult[] = []): HideApi & { calls: string[] } {
  const calls: string[] = [];
  const next = async (kind: string, commentId: string): Promise<CommentActionResult> => {
    calls.push(`${kind}:${commentId}`);
    return results.shift() ?? ok;
  };
  return { calls, hide: (_p, _a, c) => next('hide', c), unhide: (_p, _a, c) => next('unhide', c) };
}

const NOW = new Date('2026-12-05T10:00:00+07:00');
let n = 0;
let page = 0;
async function mkPage(platform = 'facebook'): Promise<number> {
  return Number((await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id) VALUES ($1,$2,$3,'meta',$4) RETURNING id", [`pg-${++n}`, `Gian ${n}`, platform, `acc-${n}`],
  ))!.id);
}
async function mkComment(pageId: number, text: string, postId = 'post-A'): Promise<{ conv: number; msg: number; commentId: string }> {
  const commentId = `cmt-${++n}`;
  const conv = Number((await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, meta) VALUES ($1,$2,'comment',$3,'Khách','staff',$4) RETURNING id",
    [pageId, `c:${commentId}`, `cust-${n}`, { post_id: postId }],
  ))!.id);
  const msg = Number((await db.one<{ id: number }>("INSERT INTO messages (conversation_id, external_id, sender, text, at) VALUES ($1,$2,'customer',$3,$4) RETURNING id", [conv, commentId, text, NOW]))!.id);
  return { conv, msg, commentId };
}
const setting = (pageId: number, key: string, value: unknown) =>
  db.query('INSERT INTO page_settings (page_id, key, value) VALUES ($1,$2,$3::jsonb) ON CONFLICT (page_id, key) DO UPDATE SET value = EXCLUDED.value', [pageId, key, JSON.stringify(value)]);
const hides = () => db.query<{ message_id: number; reason: string; unhide_at: Date | null; unhide_attempts: number }>('SELECT message_id, reason, unhide_at, unhide_attempts FROM comment_hides ORDER BY message_id');
const input = (c: { conv: number; commentId: string }, text: string, postRef: string | null = 'post-A', platform = 'facebook') =>
  ({ pageId: page, platform, account: 'acc', conversationId: c.conv, commentId: c.commentId, text, postRef });

describe.skipIf(!bin)('bình luận: tự ẩn, hiện lại, hàng loạt, tự thích; nguồn m.me', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pghide-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('038_comment_hides.sql');
    hide = await import('../../src/inbox/comment-hide.js');
    like = await import('../../src/inbox/comment-auto-like.js');
    repo = await import('../../src/inbox/repo.js');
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
    await db.query('TRUNCATE users, pages, conversations, messages, page_settings, post_prefs, comment_hides, comment_likes, conversation_ad_touches RESTART IDENTITY CASCADE');
    n = 0;
    page = await mkPage();
  });

  it('Cài đặt chung "có số điện thoại": chỉ ẩn bình luận có số, ghi hạn hiện lại theo cài đặt', async () => {
    await setting(page, 'auto_hide_comments', 'with_phone');
    await setting(page, 'auto_unhide_after', '3d');
    const withPhone = await mkComment(page, 'ship cho em 0912 345 678');
    const plain = await mkComment(page, 'giá bao nhiêu shop');
    const api = fakeApi();
    expect((await hide.autoHideComment(input(withPhone, 'ship cho em 0912 345 678'), NOW, api)).outcome).toBe('hidden');
    expect((await hide.autoHideComment(input(plain, 'giá bao nhiêu shop'), NOW, api)).outcome).toBe('not_matched');
    expect(api.calls).toEqual([`hide:${withPhone.commentId}`]);
    const rows = await hides();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ message_id: withPhone.msg, reason: 'auto' });
    expect(new Date(rows[0]!.unhide_at!).getTime()).toBe(NOW.getTime() + 3 * 86_400_000);
    // Gọi lại cho bình luận đã ẩn: không gọi Meta lần nữa
    expect((await hide.autoHideComment(input(withPhone, 'ship cho em 0912 345 678'), NOW, api)).outcome).toBe('hidden');
    expect(api.calls).toHaveLength(1);
  });

  it('"không có số điện thoại" và "tất cả"; Cài đặt tắt thì không ẩn', async () => {
    const a = await mkComment(page, 'đẹp quá');
    const api = fakeApi();
    expect((await hide.autoHideComment(input(a, 'đẹp quá'), NOW, api)).outcome).toBe('not_matched');
    await setting(page, 'auto_hide_comments', 'without_phone');
    expect((await hide.autoHideComment(input(a, 'đẹp quá'), NOW, api)).outcome).toBe('hidden');
    await setting(page, 'auto_hide_comments', 'all');
    const b = await mkComment(page, 'sđt 0987654321');
    expect((await hide.autoHideComment(input(b, 'sđt 0987654321'), NOW, api)).outcome).toBe('hidden');
    expect((await hides()).every((r) => r.unhide_at === null)).toBe(true); // chưa đặt hạn hiện lại
  });

  it('bài cấu hình ẩn riêng ở mục Bài viết thắng Cài đặt chung và không có hạn hiện lại', async () => {
    await setting(page, 'auto_unhide_after', '1d');
    await db.query("INSERT INTO post_prefs (page_id, post_ref, hidden_comments) VALUES ($1,'post-A','all'), ($1,'post-B','phone')", [page]);
    const a = await mkComment(page, 'xin giá', 'post-A');
    const b = await mkComment(page, 'xin giá', 'post-B');
    const api = fakeApi();
    expect((await hide.autoHideComment(input(a, 'xin giá', 'post-A'), NOW, api)).outcome).toBe('hidden');
    expect((await hide.autoHideComment(input(b, 'xin giá', 'post-B'), NOW, api)).outcome).toBe('not_matched');
    expect(await hides()).toMatchObject([{ message_id: a.msg, reason: 'post', unhide_at: null }]);
  });

  describe('bình luận spam', () => {
    it('gian chưa bật công tắc: bình luận có link không ẩn, không gọi Meta', async () => {
      const a = await mkComment(page, 'xem abc.com');
      const api = fakeApi();
      expect((await hide.autoHideComment(input(a, 'xem abc.com'), NOW, api)).outcome).toBe('not_matched');
      expect(api.calls).toEqual([]);
      expect(await hides()).toHaveLength(0);
    });

    it('link ngoài bị ẩn với lý do spam, không có hạn hiện lại; link Facebook thì không', async () => {
      await setting(page, 'hide_spam_comments', true);
      await setting(page, 'auto_unhide_after', '1d');
      const bad = await mkComment(page, 'kiếm tiền tại https://abc.xyz/ref');
      const fb = await mkComment(page, 'xem bài https://www.facebook.com/shop/posts/1');
      const api = fakeApi();
      expect((await hide.autoHideComment(input(bad, 'kiếm tiền tại https://abc.xyz/ref'), NOW, api)).outcome).toBe('hidden');
      expect((await hide.autoHideComment(input(fb, 'xem bài https://www.facebook.com/shop/posts/1'), NOW, api)).outcome).toBe('not_matched');
      expect(api.calls).toEqual([`hide:${bad.commentId}`]);
      expect(await hides()).toMatchObject([{ message_id: bad.msg, reason: 'spam', unhide_at: null }]);
    });

    it('bình luận chỉ tag bạn bè: gian tắt thì không hỏi Meta; gian bật thì gắn cờ vào tin, tin còn chữ thì không gắn', async () => {
      const tags = await import('../../src/inbox/comment-tags.js');
      const only = await mkComment(page, 'Trần Văn An 😍');
      const mixed = await mkComment(page, 'Trần Văn An còn hàng không');
      const calls: string[] = [];
      const api: import('../../src/inbox/comment-tags.js').TagsApi = async (_acc, id) => {
        calls.push(id);
        const message = id === only.commentId ? 'Trần Văn An 😍' : 'Trần Văn An còn hàng không';
        return { message, tags: [{ offset: 0, length: 11, name: 'Trần Văn An' }] };
      };
      const inp = (c: { msg: number; commentId: string }, text: string) => ({ pageId: page, account: 'acc', commentId: c.commentId, messageRowId: c.msg, text });
      const flag = async (id: number) => (await db.one<{ f: string | null }>("SELECT meta->>'tag_only' AS f FROM messages WHERE id=$1", [id]))!.f;
      expect(await tags.tagOnlyComment(inp(only, 'Trần Văn An 😍'), api)).toBe(false);
      expect(calls).toEqual([]);
      await setting(page, 'skip_tag_friend_comment', true);
      expect(await tags.tagOnlyComment(inp(only, 'Trần Văn An 😍'), api)).toBe(true);
      expect(await tags.tagOnlyComment(inp(mixed, 'Trần Văn An còn hàng không'), api)).toBe(false);
      expect(calls).toEqual([only.commentId, mixed.commentId]);
      expect(await flag(only.msg)).toBe('true');
      expect(await flag(mixed.msg)).toBeNull();
      // Meta không trả lời được: không gắn cờ, bình luận xử lý như thường
      const again = await mkComment(page, 'Lê Thị Bình');
      expect(await tags.tagOnlyComment(inp(again, 'Lê Thị Bình'), async () => null)).toBe(false);
      expect(await flag(again.msg)).toBeNull();
    });

    it('link tới tên miền gian tự khai không bị ẩn; link miền khác vẫn bị ẩn', async () => {
      await setting(page, 'hide_spam_comments', true);
      await setting(page, 'spam_allowed_domains', ['cuahang.vn']);
      const own = await mkComment(page, 'mẫu này https://www.cuahang.vn/whey còn không shop');
      const other = await mkComment(page, 'vào abc.xyz/ref nhận quà');
      const api = fakeApi();
      expect((await hide.autoHideComment(input(own, 'mẫu này https://www.cuahang.vn/whey còn không shop'), NOW, api)).outcome).toBe('not_matched');
      expect((await hide.autoHideComment(input(other, 'vào abc.xyz/ref nhận quà'), NOW, api)).outcome).toBe('hidden');
      expect(api.calls).toEqual([`hide:${other.commentId}`]);
    });

    it('từ khoá của gian: không phân biệt hoa thường và dấu; hiện lại bằng tay thì xoá dòng ẩn', async () => {
      await setting(page, 'hide_spam_comments', true);
      await setting(page, 'spam_keywords', ['cá độ']);
      const a = await mkComment(page, 'Nhận CA DO bóng đá');
      const ok2 = await mkComment(page, 'giá tốt quá shop');
      const api = fakeApi();
      expect((await hide.autoHideComment(input(a, 'Nhận CA DO bóng đá'), NOW, api)).outcome).toBe('hidden');
      expect((await hide.autoHideComment(input(ok2, 'giá tốt quá shop'), NOW, api)).outcome).toBe('not_matched');
      expect(await hides()).toMatchObject([{ message_id: a.msg, reason: 'spam' }]);
      // Quản trị hiện lại hàng loạt theo bài: dòng ẩn bị xoá
      const r = await hide.bulkCommentVisibility({ id: page, platform: 'facebook', account: 'acc' }, 'post-A', 'show', api);
      expect(r).toMatchObject({ done: 1, failed: 0 });
      expect(await hides()).toHaveLength(0);
    });

    it('cùng một người đăng nguyên văn từ lần thứ 3 trong 24 giờ thì ẩn; người khác, quá 24 giờ, văn bản khác không tính', async () => {
      await setting(page, 'hide_spam_comments', true);
      const text = 'Mua ngay giá rẻ inbox em';
      const mk = async (cust: string, t: string, at: Date, postId = 'post-A') => {
        const commentId = `cmt-${++n}`;
        const conv = Number((await db.one<{ id: number }>(
          "INSERT INTO conversations (page_id, external_id, source, customer_external_id, status, meta) VALUES ($1,$2,'comment',$3,'staff',$4) RETURNING id", [page, `c:${commentId}`, cust, { post_id: postId }],
        ))!.id);
        const msg = Number((await db.one<{ id: number }>("INSERT INTO messages (conversation_id, external_id, sender, text, at) VALUES ($1,$2,'customer',$3,$4) RETURNING id", [conv, commentId, t, at]))!.id);
        return { conv, msg, commentId };
      };
      const hour = 3_600_000;
      await mk('u1', text, new Date(NOW.getTime() - 30 * hour)); // quá 24 giờ
      await mk('u2', text, new Date(NOW.getTime() - 2 * hour)); // người khác
      await mk('u1', text.toLowerCase(), new Date(NOW.getTime() - 5 * hour)); // viết thường, vẫn là nguyên văn
      const second = await mk('u1', text, new Date(NOW.getTime() - hour));
      await mk('u1', 'câu khác hẳn', new Date(NOW.getTime() - hour));
      const api = fakeApi();
      expect((await hide.autoHideComment(input(second, text), NOW, api)).outcome).toBe('not_matched'); // mới 2 lần trong 24 giờ
      const third = await mk('u1', `  ${text}  `, NOW);
      expect((await hide.autoHideComment(input(third, text), NOW, api)).outcome).toBe('hidden');
      expect(api.calls).toEqual([`hide:${third.commentId}`]);
      expect(await hides()).toMatchObject([{ message_id: third.msg, reason: 'spam' }]);
    });

    it('Meta từ chối ẩn spam: báo failed, không ghi dòng ẩn', async () => {
      await setting(page, 'hide_spam_comments', true);
      const a = await mkComment(page, 'vào abc.com');
      expect(await hide.autoHideComment(input(a, 'vào abc.com'), NOW, fakeApi([fail]))).toEqual({ outcome: 'failed', error: 'meta_permission' });
      expect(await hides()).toHaveLength(0);
    });

    it('luật ẩn theo cấu hình đi trước: bình luận khớp cả hai vẫn ghi lý do auto', async () => {
      await setting(page, 'hide_spam_comments', true);
      await setting(page, 'auto_hide_comments', 'all');
      const a = await mkComment(page, 'vào abc.com');
      await hide.autoHideComment(input(a, 'vào abc.com'), NOW, fakeApi());
      expect(await hides()).toMatchObject([{ message_id: a.msg, reason: 'auto' }]);
    });
  });

  it('Meta từ chối: báo failed kèm mã lỗi, không ghi là đã ẩn', async () => {
    await setting(page, 'auto_hide_comments', 'all');
    const a = await mkComment(page, 'abc');
    const r = await hide.autoHideComment(input(a, 'abc'), NOW, fakeApi([fail]));
    expect(r).toEqual({ outcome: 'failed', error: 'meta_permission' });
    expect(await hides()).toHaveLength(0);
  });

  it('hiện lại đúng hạn: thành công thì bỏ dòng; lỗi thì thử lại sau 6 giờ, quá 3 lần thì thôi', async () => {
    const due = await mkComment(page, 'a');
    const later = await mkComment(page, 'b');
    const bad = await mkComment(page, 'c');
    await hide.recordHide(due.msg, page, due.commentId, 'auto', new Date(NOW.getTime() - 1000));
    await hide.recordHide(later.msg, page, later.commentId, 'auto', new Date(NOW.getTime() + 86_400_000));
    await hide.recordHide(bad.msg, page, bad.commentId, 'auto', new Date(NOW.getTime() - 500));
    const api = fakeApi([ok, fail]);
    expect(await hide.unhideDue(NOW, api)).toEqual({ shown: 1, failed: 1 });
    expect(api.calls).toEqual([`unhide:${due.commentId}`, `unhide:${bad.commentId}`]);
    let rows = await hides();
    expect(rows.map((r) => r.message_id)).toEqual([later.msg, bad.msg]);
    const retry = rows.find((r) => r.message_id === bad.msg)!;
    expect(retry.unhide_attempts).toBe(1);
    expect(new Date(retry.unhide_at!).getTime()).toBe(NOW.getTime() + hide.UNHIDE_RETRY_MS);
    // Hai lần lỗi nữa: hết lượt, không còn hạn (vẫn đang ẩn)
    for (const t of [1, 2]) await hide.unhideDue(new Date(NOW.getTime() + t * (hide.UNHIDE_RETRY_MS + 1000)), fakeApi([fail]));
    rows = await hides();
    expect(rows.find((r) => r.message_id === bad.msg)).toMatchObject({ unhide_attempts: 3, unhide_at: null });
  });

  it('ẩn và hiện hàng loạt theo bài: chỉ bình luận khách của bài đó, không ẩn lặp, hiện lại thì bỏ dòng', async () => {
    const a1 = await mkComment(page, '1', 'post-A');
    const a2 = await mkComment(page, '2', 'post-A');
    const b1 = await mkComment(page, '3', 'post-B');
    await db.query("INSERT INTO messages (conversation_id, external_id, sender, text, at) VALUES ($1,'reply-1','staff','dạ',$2)", [a1.conv, NOW]); // trả lời của trang không bị ẩn
    const target = { id: page, platform: 'facebook', account: 'acc' };
    const api = fakeApi();
    expect(await hide.bulkCommentVisibility(target, 'post-A', 'hide', api)).toEqual({ done: 2, failed: 0, remaining: 0 });
    expect(api.calls.sort()).toEqual([`hide:${a1.commentId}`, `hide:${a2.commentId}`].sort());
    expect((await hides()).map((r) => [r.message_id, r.reason])).toEqual([[a1.msg, 'bulk'], [a2.msg, 'bulk']]);
    expect(await hide.bulkCommentVisibility(target, 'post-A', 'hide', api)).toEqual({ done: 0, failed: 0, remaining: 0 });
    expect(await hide.bulkCommentVisibility(target, 'post-A', 'show', fakeApi([ok, fail]))).toEqual({ done: 1, failed: 1, remaining: 0 });
    expect(await hides()).toHaveLength(1);
    expect(b1.msg).toBeGreaterThan(0);
  });

  it('tự thích khi trả lời: chỉ khi gian bật, chỉ bình luận Facebook, không thích lặp', async () => {
    const c = await mkComment(page, 'tư vấn em');
    const conv = { id: c.conv, page_id: page, channel_kind: 'meta', platform: 'facebook', account: 'acc', external_id: `c:${c.commentId}` };
    const user = Number((await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv','NV','agent') RETURNING id"))!.id);
    const liked: string[] = [];
    const fn = async (_a: string, id: string): Promise<CommentActionResult> => {
      liked.push(id);
      return ok;
    };
    expect(await like.autoLikeAfterReply(conv, user, fn)).toBeNull(); // gian chưa bật
    await setting(page, 'auto_like_comment', true);
    expect(await like.autoLikeAfterReply({ ...conv, platform: 'instagram' }, user, fn)).toBeNull();
    expect(await like.autoLikeAfterReply({ ...conv, external_id: 'm:psid' }, user, fn)).toBeNull(); // hội thoại tin nhắn
    expect(await like.autoLikeAfterReply(conv, user, fn)).toBe(c.commentId);
    expect(await like.autoLikeAfterReply(conv, user, fn)).toBeNull(); // đã thích
    expect(liked).toEqual([c.commentId]);
    expect((await db.query('SELECT 1 FROM comment_likes WHERE message_id=$1', [c.msg]))).toHaveLength(1);
  });

  it('khách vào từ đường dẫn m.me có nguồn: ghi meta.link_ref, giữ nguyên nguồn quảng cáo, tin sau không làm mất nguồn', async () => {
    const base: InboundMessage = {
      channel: 'meta', account: 'acc-1', platform: 'facebook', source: 'inbox', conversationId: 'm:psid-1', messageId: 'mid-1', sender: 'customer',
      text: 'chào shop', attachments: [], customerId: 'psid-1', customerName: 'Khách', at: NOW.toISOString(), dedupeKey: 'k1', meta: { ad_id: 'ad-9' },
      ad: { type: 'ad', id: 'ad-9', platform: 'facebook', at: NOW.toISOString() },
    } as InboundMessage;
    const first = await repo.ingest(page, base);
    await repo.ingest(page, { ...base, messageId: 'mid-2', dedupeKey: 'k2', text: 'em hỏi tiếp', meta: { link_ref: 'tiktok-bio' }, ad: { type: 'link', id: 'tiktok-bio', platform: 'facebook', at: NOW.toISOString() } } as InboundMessage);
    await repo.ingest(page, { ...base, messageId: 'mid-3', dedupeKey: 'k3', text: 'alo', meta: {}, ad: undefined } as InboundMessage);
    const conv = await db.one<{ meta: Record<string, unknown>; source_ref: Record<string, unknown> }>('SELECT meta, source_ref FROM conversations WHERE id=$1', [first.conv.id]);
    expect(conv!.meta).toMatchObject({ link_ref: 'tiktok-bio', ad_id: 'ad-9' });
    expect(conv!.source_ref).toMatchObject({ type: 'ad', id: 'ad-9' });
    expect(await db.query('SELECT kind FROM conversation_ad_touches WHERE conversation_id=$1', [first.conv.id])).toEqual([{ kind: 'ad' }]);
  });
});
