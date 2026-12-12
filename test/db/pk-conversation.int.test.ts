// Màn hội thoại kiểu Pancake trên Postgres thật (bản tạm tự dựng): từng nút lọc cho đúng tập và số đếm, gắn/gỡ thẻ ghi label_events,
// nhận SĐT, ghi chú, sao, chưa đọc, người đang xem, phạm vi gian (404). Không có initdb/postgres thì bỏ qua. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';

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

type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let resetContactSyncMarks: (() => void) | undefined;
let routes: typeof import('../../src/server/api/pk/conversation.js').pkConversationRoutes;
let n = 0;

async function mkUser(name: string, role = 'agent'): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, role]))!.id;
}
async function mkPage(code: string, platform = 'shopee'): Promise<number> {
  return (await db.one<{ id: number }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
    [`pg-${++n}`, `Gian ${code}`, platform, platform === 'shopee' ? 'shopee' : 'meta', `acc-${n}`, code],
  ))!.id;
}
interface ConvOpts { status?: string; source?: string; assignee?: number | null; meta?: unknown; customer?: string; needsCheck?: boolean; extId?: string }
async function mkConv(pageId: number, o: ConvOpts = {}): Promise<number> {
  return (await db.one<{ id: number }>(
    `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, assignee_user_id, needs_check, meta, last_message_at, last_customer_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb, now(), now()) RETURNING id`,
    [pageId, `c-${++n}`, o.source ?? 'inbox', o.extId ?? null, o.customer ?? 'Khách', o.status ?? 'bot', o.assignee ?? null, o.needsCheck ?? false, o.meta ? JSON.stringify(o.meta) : null],
  ))!.id;
}
/** Thêm tin; `ago` là bao lâu trước. Tin khách cập nhật last_customer_at, tin trang cập nhật last_message_at như đường ghi thật. */
async function addMsg(c: number, sender: 'customer' | 'bot' | 'staff', text: string, ago = '1 minute'): Promise<void> {
  await db.query("INSERT INTO messages (conversation_id, sender, text, at, created_at) VALUES ($1,$2,$3, now() - $4::interval, now() - $4::interval)", [c, sender, text, ago]);
  await db.query(
    `UPDATE conversations SET last_message_at = now() - $2::interval, last_customer_at = CASE WHEN $3 THEN now() - $2::interval ELSE last_customer_at END WHERE id=$1`,
    [c, ago, sender === 'customer'],
  );
}
const mkLabel = async (name: string, tone = 0): Promise<number> =>
  (await db.one<{ id: number }>('INSERT INTO labels (name, name_key, tone) VALUES ($1,$2,$3) RETURNING id', [name, name.toLowerCase(), tone]))!.id;

function appFor(user: Partial<AuthUser> & { id: number }): Hono<AppEnv> {
  const full: AuthUser = { username: 'u', display_name: `u${user.id}`, role: 'lead', scopes: [{ role: 'lead', all: true, codes: [] }], ...user };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', full), next()));
  app.route('/pk', routes);
  return app;
}
const json = (body: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

interface ListRes { conversations: { id: number; unread: number; has_phone: boolean; starred: boolean; viewers: string[]; labels: { id: number }[] }[]; total: number }
async function list(app: Hono<AppEnv>, qs = ''): Promise<{ ids: number[]; total: number; rows: ListRes['conversations'] }> {
  const r = await app.request(`/pk/list?${qs}`);
  expect(r.status).toBe(200);
  const j = (await r.json()) as ListRes;
  return { ids: j.conversations.map((c) => Number(c.id)).sort((a, b) => a - b), total: j.total, rows: j.conversations };
}
const sorted = (...ids: number[]): number[] => ids.sort((a, b) => a - b);

describe.skipIf(!bin)('màn hội thoại kiểu Pancake trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgpk-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('010_pk_conversation.sql');
    routes = (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes;
    resetContactSyncMarks = (await import('../../src/server/pk-conversation/contacts-sync.js')).resetContactSyncMarks;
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
    await db.query('TRUNCATE users, pages, conversations, messages, conversation_reads, user_scopes, audit_log, turns, labels, quick_replies RESTART IDENTITY CASCADE');
    resetContactSyncMarks?.();
    n = 0;
  });

  it('migration 010: ghi chú một dòng cũ thành ghi chú đầu tiên trong danh sách', async () => {
    const u = await mkUser('an');
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    await db.query("UPDATE conversations SET note='Khách quen', note_by=$2, note_at=now() WHERE id=$1", [c, u]);
    const sql = readFileSync(path.resolve('db/migrations/010_pk_conversation.sql'), 'utf8');
    const start = sql.indexOf('INSERT INTO conversation_notes');
    await db.query(sql.slice(start, sql.indexOf(';', start) + 1));
    const notes = await db.query<{ body: string; user_id: number }>('SELECT body, user_id FROM conversation_notes WHERE conversation_id=$1', [c]);
    expect(notes).toEqual([{ body: 'Khách quen', user_id: u }]);
  });

  describe('11 nút lọc cho đúng tập và số đếm', () => {
    let app: Hono<AppEnv>;
    let me: number;
    let other: number;
    let p1: number;
    let ids: Record<string, number>;

    beforeEach(async () => {
      me = await mkUser('me', 'lead');
      other = await mkUser('other');
      p1 = await mkPage('SP·GVN');
      const p2 = await mkPage('FB·ABC', 'facebook');
      app = appFor({ id: me });
      ids = {
        phone: await mkConv(p1, { status: 'staff', assignee: other, customer: 'Có số' }), // khách chưa được trả lời, có SĐT
        plain: await mkConv(p1, { customer: 'Hỏi giá' }), // bot đã trả lời
        draft: await mkConv(p1, { status: 'draft', customer: 'Chờ nháp' }),
        comment: await mkConv(p1, { source: 'comment', meta: { video_id: 'v1' }, customer: 'Bình luận live' }),
        post: await mkConv(p1, { source: 'comment', meta: { post_id: 'post9' }, customer: 'Bình luận bài' }),
        closed: await mkConv(p1, { status: 'closed', customer: 'Đã xong' }),
        wait: await mkConv(p1, { status: 'staff', customer: 'Chờ người' }),
        check: await mkConv(p1, { needsCheck: true, customer: 'Cần kiểm' }),
        fb: await mkConv(p2, { customer: 'Bên Facebook' }),
      };
      await addMsg(ids.phone!, 'customer', 'Gọi em số 0912 345 678 nhé', '30 minutes');
      await addMsg(ids.plain!, 'customer', 'Whey giá sao', '20 minutes');
      await addMsg(ids.plain!, 'bot', 'Dạ 500k ạ', '19 minutes');
      await addMsg(ids.draft!, 'customer', 'Còn hàng không', '15 minutes');
      await addMsg(ids.comment!, 'customer', 'Giá bao nhiêu', '10 minutes');
      await addMsg(ids.post!, 'customer', 'Ship tỉnh không', '9 minutes');
      await addMsg(ids.post!, 'staff', 'Có ạ', '8 minutes');
      await addMsg(ids.closed!, 'customer', 'Cảm ơn', '2 days');
      await addMsg(ids.wait!, 'customer', 'Email lan@gmail.com', '40 minutes');
      await addMsg(ids.check!, 'customer', 'Ok', '5 minutes');
      await addMsg(ids.fb!, 'customer', 'Chào shop', '3 minutes');
      await db.query("UPDATE conversations SET waiting_since = now() - interval '40 minutes' WHERE id=$1", [ids.wait]);
    });

    it('nút 1 Tất cả: mặc định "Cần xử lý" bỏ hội thoại xong; đủ 3 chế độ; số đếm khớp số dòng', async () => {
      const open = await list(app);
      expect(open.ids).toEqual(sorted(...Object.entries(ids).filter(([k]) => k !== 'closed').map(([, v]) => v)));
      expect(open.total).toBe(open.ids.length);
      expect((await list(app, 'done=done')).ids).toEqual([ids.closed]);
      expect((await list(app, 'done=all')).total).toBe(Object.keys(ids).length);
      expect((await list(app, `page_ids=${p1}`)).ids).not.toContain(ids.fb);
    });

    it('hội thoại là đánh giá Google: danh sách trả số sao và còn chờ câu trả lời công khai không; hội thoại khác thì không có sao', async () => {
      const row = async (): Promise<{ review_stars: number | null; review_open: boolean }> =>
        (await list(app, 'done=all')).rows.find((r) => r.id === ids.plain) as unknown as { review_stars: number | null; review_open: boolean };
      expect(await row()).toMatchObject({ review_stars: null, review_open: false });
      await db.query("INSERT INTO google_reviews (page_id, review_id, conversation_id, stars, review_updated_at, has_reply) VALUES ($1, 'rv-1', $2, 2, now(), false)", [p1, ids.plain]);
      expect(await row()).toMatchObject({ review_stars: 2, review_open: true });
      await db.query("UPDATE google_reviews SET has_reply = true, reply_at = now() WHERE review_id = 'rv-1'");
      expect(await row()).toMatchObject({ review_stars: 2, review_open: false });
      // Khách hạ sao sau khi đã được trả lời: lại tính là còn chờ tới khi có câu trả lời mới
      await db.query("UPDATE google_reviews SET bad_since = now() + interval '1 minute' WHERE review_id = 'rv-1'");
      expect(await row()).toMatchObject({ review_stars: 2, review_open: true });
    });

    it('chi tiết hội thoại có tổng số tin (khách, bot, nhân viên) cho khối khách ở màn tạo đơn; hội thoại không có tin thì 0', async () => {
      const detail = async (id: number | undefined): Promise<{ conversation: { message_count: number; order_count: number } }> => (await (await app.request(`/pk/conversations/${id}`)).json()) as { conversation: { message_count: number; order_count: number } };
      expect((await detail(ids.plain)).conversation).toMatchObject({ message_count: 2, order_count: 0 });
      expect((await detail(ids.post)).conversation.message_count).toBe(2);
      expect((await detail(ids.comment)).conversation.message_count).toBe(1);
    });

    it('tin khách trích một tin cũ: chi tiết hội thoại và trang tin cũ hơn trả kèm tin được trích; tin gốc không có thì báo có trích mà không có nội dung', async () => {
      const c = await mkConv(p1, { customer: 'Hải' });
      const add = async (sender: string, text: string, ext: string, ago: string, meta: unknown = null, attachments: unknown = null): Promise<number> =>
        (await db.one<{ id: number }>(
          'INSERT INTO messages (conversation_id, sender, text, external_id, meta, attachments, at, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb, now() - $7::interval, now() - $7::interval) RETURNING id',
          [c, sender, text, ext, meta ? JSON.stringify(meta) : null, attachments ? JSON.stringify(attachments) : null, ago],
        ))!.id;
      const link = await add('staff', 'https://gymplaza.vn/pvl-iso-gold-with-probiotic-5lbs', 'zl-link', '3 hours');
      const photo = await add('staff', '', 'zl-anh', '170 minutes', null, [{ type: 'image', file_id: 'f1' }]);
      await add('customer', 'Cái này bao nhiêu serving', 'zl-1', '2 hours', { quote_msg_id: 'zl-link' });
      await add('customer', 'Ảnh này là vị gì', 'zl-2', '110 minutes', { quote_msg_id: 'zl-anh' });
      await add('customer', 'Còn cái này', 'zl-3', '100 minutes', { quote_msg_id: 'zl-khong-co' });
      const last = await add('customer', 'Ship nhé', 'zl-4', '90 minutes');
      // Tin gốc cùng mã ở hội thoại khác không được lấy nhầm
      const other = await mkConv(p1, { customer: 'Người khác' });
      await db.query("INSERT INTO messages (conversation_id, sender, text, external_id, at) VALUES ($1,'staff','tin của hội thoại khác','zl-khong-co', now())", [other]);

      type Msg = { text: string | null; has_quote: boolean; quote: { id: number; sender: string; text: string | null; kind: string | null; files: string[] } | null };
      const check = (msgs: Msg[]): void => {
        const by = (t: string): Msg => msgs.find((m) => m.text === t)!;
        expect(by('Cái này bao nhiêu serving')).toMatchObject({ has_quote: true, quote: { id: link, sender: 'staff', text: 'https://gymplaza.vn/pvl-iso-gold-with-probiotic-5lbs', files: [] } });
        expect(by('Ảnh này là vị gì')).toMatchObject({ has_quote: true, quote: { id: photo, sender: 'staff', text: '', files: ['image'] } });
        expect(by('Còn cái này')).toMatchObject({ has_quote: true, quote: null });
      };
      const detail = (await (await app.request(`/pk/conversations/${c}`)).json()) as { messages: Msg[] };
      check(detail.messages);
      expect(detail.messages.find((m) => m.text === 'Ship nhé')).toMatchObject({ has_quote: false, quote: null });
      const older = (await (await app.request(`/pk/conversations/${c}/messages?before=${last}`)).json()) as { messages: Msg[] };
      check(older.messages);
    });

    it('nút 2 chưa đọc: mở bình luận thì hết chưa đọc, mở tin nhắn mà chưa trả lời thì vẫn chưa đọc; kết hợp với nút khác', async () => {
      const all = await list(app, 'unread=1');
      expect(all.ids).toEqual(sorted(ids.phone!, ids.draft!, ids.comment!, ids.wait!, ids.check!, ids.fb!));
      // plain: bot đã trả lời sau tin khách nên không còn chưa đọc
      // Bình luận: mở ra xem là coi như đã xử lý
      expect((await app.request(`/pk/conversations/${ids.comment}/open`, { method: 'POST' })).status).toBe(200);
      expect((await list(app, 'unread=1')).ids).not.toContain(ids.comment);
      // Tin nhắn: mở ra xem mà chưa trả lời thì vẫn chưa đọc
      expect((await app.request(`/pk/conversations/${ids.phone}/open`, { method: 'POST' })).status).toBe(200);
      expect((await list(app, 'unread=1')).ids).toContain(ids.phone);
      // kết hợp: chưa đọc + có SĐT vẫn là hội thoại duy nhất có SĐT
      expect((await list(app, 'unread=1&phone=has')).ids).toEqual([ids.phone]);
    });

    it('bình luận đã gắn cờ chỉ tag bạn bè không tính chưa đọc; bỏ cờ thì tính lại', async () => {
      expect((await list(app, 'unread=1')).ids).toContain(ids.wait);
      const before = await db.query<{ id: number; meta: unknown }>("SELECT id, meta FROM messages WHERE conversation_id=$1 AND sender='customer'", [ids.wait]);
      await db.query(`UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || '{"tag_only": true}'::jsonb WHERE conversation_id=$1 AND sender='customer'`, [ids.wait]);
      expect((await list(app, 'unread=1')).ids).not.toContain(ids.wait);
      for (const m of before) await db.query('UPDATE messages SET meta=$2::jsonb WHERE id=$1', [m.id, m.meta === null ? null : JSON.stringify(m.meta)]);
      expect((await list(app, 'unread=1')).ids).toContain(ids.wait);
    });

    it('nút 3 bình luận và các mục con; nút 4 tin nhắn', async () => {
      expect((await list(app, 'kind=comment')).ids).toEqual(sorted(ids.comment!, ids.post!));
      expect((await list(app, 'kind=comment&comment=all')).ids).toEqual(sorted(ids.comment!, ids.post!));
      expect((await list(app, 'kind=comment&comment=livestream')).ids).toEqual([ids.comment]);
      expect((await list(app, 'kind=comment&comment=not_livestream')).ids).toEqual([ids.post]);
      // Chưa gửi tin nhắn riêng: trả lời công khai dưới bình luận (bài "post") không tính là đã nhắn riêng
      expect((await list(app, 'kind=comment&comment=no_dm')).ids).toEqual(sorted(ids.comment!, ids.post!));
      await db.query("UPDATE messages SET external_id='cmt-9' WHERE conversation_id=$1 AND sender='customer'", [ids.post]);
      await db.query("INSERT INTO private_replies (comment_id, page_id) VALUES ('cmt-9', $1)", [p1]);
      expect((await list(app, 'kind=comment&comment=no_dm')).ids).toEqual([ids.comment]);
      expect((await list(app, 'kind=comment&comment=order_marked')).ids).toEqual([]);
      const msgs = await list(app, 'kind=message');
      expect(msgs.ids).not.toContain(ids.comment);
      expect(msgs.ids).toContain(ids.phone);
    });

    it('nút 5 đánh giá: chưa có dữ liệu nên rỗng', async () => {
      expect((await list(app, 'rated=1')).total).toBe(0);
    });

    it('nút 6 và 7 có / không có số điện thoại; tin mới có số khác thì số được cập nhật', async () => {
      expect((await list(app, 'phone=has')).ids).toEqual([ids.phone]);
      const none = await list(app, 'phone=none');
      expect(none.ids).not.toContain(ids.phone);
      expect(none.total + 1).toBe((await list(app)).total);
      expect(await db.one('SELECT customer_phone, has_phone FROM conversations WHERE id=$1', [ids.phone])).toEqual({ customer_phone: '0912345678', has_phone: true });
      await addMsg(ids.phone!, 'customer', 'đổi sang 0987.654.321', '0 seconds');
      await list(app);
      expect(await db.one('SELECT customer_phone FROM conversations WHERE id=$1', [ids.phone])).toEqual({ customer_phone: '0987654321' });
      await addMsg(ids.plain!, 'customer', 'sdt +84 910 000 004', '0 seconds');
      expect((await list(app, 'phone=has')).ids).toEqual(sorted(ids.phone!, ids.plain!));
    });

    it('nút 8 chưa trả lời: lọc và 3 kiểu sắp xếp', async () => {
      const un = await list(app, 'unanswered=newest');
      expect(un.ids).not.toContain(ids.plain); // bot đã trả lời
      expect(un.ids).not.toContain(ids.post); // nhân viên đã trả lời
      const newest = (await (await app.request('/pk/list?unanswered=newest')).json()) as ListRes;
      expect(newest.conversations.slice(0, 2).map((c) => Number(c.id))).toEqual([ids.check, ids.fb]); // cần kiểm tay ghim đầu, rồi tin khách mới nhất
      const longest = (await (await app.request('/pk/list?unanswered=longest')).json()) as ListRes;
      expect(longest.conversations.slice(0, 2).map((c) => Number(c.id))).toEqual([ids.check, ids.wait]); // sau hội thoại ghim: chờ lâu nhất
      // "đã đọc nhưng chưa trả lời": mở hội thoại rồi vẫn chưa trả lời
      await app.request(`/pk/conversations/${ids.fb}/open`, { method: 'POST' });
      expect((await list(app, 'unanswered=read')).ids).toEqual([ids.fb]);
    });

    it('nút 9 khoảng thời gian theo ngày cập nhật', async () => {
      const from = new Date(Date.now() - 12 * 60_000).toISOString();
      expect((await list(app, `from=${encodeURIComponent(from)}`)).ids).toEqual(sorted(ids.comment!, ids.post!, ids.check!, ids.fb!));
      const to = new Date(Date.now() - 12 * 60_000).toISOString();
      const old = await list(app, `done=all&to=${encodeURIComponent(to)}`);
      expect(old.ids).toContain(ids.closed);
      expect(old.ids).not.toContain(ids.fb);
    });

    it('nút 10 nguồn bài viết, livestream', async () => {
      expect((await list(app, 'source=post')).ids).toEqual(sorted(ids.comment!, ids.post!));
      expect((await list(app, 'source=post&source_ids=post9')).ids).toEqual([ids.post]);
      expect((await list(app, 'source=post&source_ids=post9,v1&source_mode=and')).ids).toEqual([]);
      expect((await list(app, 'source=ads')).ids).toEqual([]);
      const r = await app.request('/pk/sources');
      expect(((await r.json()) as { sources: { id: string }[] }).sources.map((s) => s.id).sort()).toEqual(['post9', 'v1']);
    });

    it('nút 11 nhân viên: chưa phân công, của tôi, bot, một người; "và" hai người thì rỗng', async () => {
      expect((await list(app, `staff=${other}`)).ids).toEqual([ids.phone]);
      expect((await list(app, 'staff_none=1')).ids).not.toContain(ids.phone);
      expect((await list(app, 'staff_bot=1')).ids).toEqual(sorted(ids.plain!, ids.draft!, ids.comment!, ids.post!, ids.check!, ids.fb!));
      await db.query("UPDATE conversations SET assignee_user_id=$2 WHERE id=$1", [ids.wait, me]);
      expect((await list(app, 'staff_me=1')).ids).toEqual([ids.wait]);
      expect((await list(app, `staff=${other},${me}&staff_mode=and`)).ids).toEqual([]);
      expect((await list(app, `staff=${other},${me}&staff_mode=or`)).ids).toEqual(sorted(ids.phone!, ids.wait!));
    });

    it('tìm kiếm theo tên, nội dung, số điện thoại (mọi cách viết), email; không dùng cùng bộ lọc', async () => {
      expect((await list(app, `q=${encodeURIComponent('Hỏi giá')}`)).ids).toEqual([ids.plain]);
      expect((await list(app, `q=${encodeURIComponent('Whey')}`)).ids).toEqual([ids.plain]);
      expect((await list(app, `q=${encodeURIComponent('0912 345 678')}`)).ids).toEqual([ids.phone]);
      expect((await list(app, `q=${encodeURIComponent('+84912345678')}`)).ids).toEqual([ids.phone]);
      expect((await list(app, `q=${encodeURIComponent('lan@gmail.com')}`)).ids).toEqual([ids.wait]);
      expect((await list(app, `q=${encodeURIComponent('Cảm ơn')}&done=all`)).ids).toEqual([ids.closed]); // tìm cả hội thoại đã xong
    });

    it('trạng thái riêng của bot-cs: Nháp bot, Cần kiểm, Chờ nhân viên, Xong', async () => {
      expect((await list(app, 'sys_in=draft')).ids).toEqual([ids.draft]);
      expect((await list(app, 'sys_in=check')).ids).toEqual([ids.check]);
      expect((await list(app, 'sys_in=draft,check&tag_mode=or')).ids).toEqual(sorted(ids.draft!, ids.check!));
      expect((await list(app, 'sys_out=draft,check')).ids).not.toContain(ids.draft);
      // Chờ nhân viên = chưa có người phụ trách chính trong trạng thái staff
      const waiting = (await list(app, 'staff_none=1')).rows.map((r) => Number(r.id));
      expect(waiting).toContain(ids.wait);
      // Hội thoại cần kiểm ghim lên đầu danh sách
      const first = (await (await app.request('/pk/list')).json()) as ListRes;
      expect(Number(first.conversations[0]!.id)).toBe(ids.check);
    });

    it('lọc thẻ: có chứa (HOẶC, VÀ), loại trừ, không gắn thẻ', async () => {
      const [a, b] = [await mkLabel('Mua hàng'), await mkLabel('Câu hỏi')];
      for (const [c, l] of [[ids.plain, a], [ids.plain, b], [ids.draft, a], [ids.fb, b]] as const) await db.query('INSERT INTO conversation_labels (conversation_id, label_id) VALUES ($1,$2)', [c, l]);
      expect((await list(app, `tag_in=${a},${b}&tag_mode=or`)).ids).toEqual(sorted(ids.plain!, ids.draft!, ids.fb!));
      expect((await list(app, `tag_in=${a},${b}&tag_mode=and`)).ids).toEqual([ids.plain]);
      expect((await list(app, `tag_out=${a}`)).ids).not.toContain(ids.plain);
      expect((await list(app, `tag_out=${a}`)).ids).toContain(ids.fb);
      const none = await list(app, 'no_tag=1');
      expect(none.ids).not.toContain(ids.plain);
      expect(none.ids).toContain(ids.phone);
      // nhãn trên dòng hội thoại
      const rows = (await list(app, `tag_in=${a}`)).rows;
      expect(rows.find((r) => Number(r.id) === ids.plain)!.labels.map((l) => Number(l.id)).sort((x, y) => x - y)).toEqual(sorted(a, b));
    });

    it('sao: lọc "Có gắn sao" chỉ của riêng mình', async () => {
      expect((await app.request(`/pk/conversations/${ids.plain}/star`, { method: 'PUT', ...json({ on: true }) })).status).toBe(200);
      expect((await list(app, 'star=1')).ids).toEqual([ids.plain]);
      expect((await list(appFor({ id: other }), 'star=1')).ids).toEqual([]);
      await app.request(`/pk/conversations/${ids.plain}/star`, { method: 'PUT', ...json({ on: false }) });
      expect((await list(app, 'star=1')).ids).toEqual([]);
    });

    it('cuộn tải thêm: limit, offset và tổng không đổi giữa các trang', async () => {
      const p1res = (await (await app.request('/pk/list?limit=3&offset=0')).json()) as ListRes;
      const p2res = (await (await app.request('/pk/list?limit=3&offset=3')).json()) as ListRes;
      const p3res = (await (await app.request('/pk/list?limit=3&offset=6')).json()) as ListRes;
      const got = [...p1res.conversations, ...p2res.conversations, ...p3res.conversations].map((c) => Number(c.id));
      expect(new Set(got).size).toBe(got.length);
      expect(got).toHaveLength(p1res.total);
      expect(p2res.total).toBe(p1res.total);
    });

    it('chưa đọc đẩy lên đầu, tắt được', async () => {
      await app.request(`/pk/conversations/${ids.fb}/open`, { method: 'POST' }); // fb đã đọc, mới nhất theo thời gian
      await addMsg(ids.phone!, 'customer', 'tin cũ hơn nhưng chưa đọc', '1 hour');
      const on = (await (await app.request('/pk/list?unread_first=1')).json()) as ListRes;
      const firstReadIdx = on.conversations.findIndex((c) => Number(c.unread) === 0);
      expect(on.conversations.slice(0, firstReadIdx).every((c) => Number(c.unread) > 0)).toBe(true);
    });
  });

  it('gắn và gỡ thẻ một lần bấm, ghi label_events đúng người, bấm lặp không ghi thêm', async () => {
    const u = await mkUser('an', 'lead');
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    const l = await mkLabel('Khiếu nại');
    const app = appFor({ id: u });
    const put = (on: boolean) => app.request(`/pk/conversations/${c}/labels/${l}`, { method: 'PUT', ...json({ on }) });
    expect(((await (await put(true)).json()) as { changed: boolean }).changed).toBe(true);
    expect(((await (await put(true)).json()) as { changed: boolean }).changed).toBe(false);
    expect(await db.one('SELECT count(*)::int AS n FROM conversation_labels WHERE conversation_id=$1', [c])).toEqual({ n: 1 });
    expect(((await (await put(false)).json()) as { changed: boolean }).changed).toBe(true);
    expect(((await (await put(false)).json()) as { changed: boolean }).changed).toBe(false);
    const ev = await db.query<{ action: string; label_name: string; user_id: number }>('SELECT action, label_name, user_id FROM label_events WHERE conversation_id=$1 ORDER BY id', [c]);
    expect(ev).toEqual([{ action: 'add', label_name: 'Khiếu nại', user_id: u }, { action: 'remove', label_name: 'Khiếu nại', user_id: u }]);
    expect((await app.request(`/pk/conversations/${c}/labels/9999`, { method: 'PUT', ...json({ on: true }) })).status).toBe(404);
    // lịch sử trả đúng người và thẻ, kèm phân công từ nhật ký
    await db.query("INSERT INTO audit_log (user_id, action, entity, entity_id, after) VALUES ($1,'INBOX_ASSIGN','conversation',$2, $3::jsonb)", [u, String(c), JSON.stringify({ assignee: u })]);
    const h = (await (await app.request(`/pk/conversations/${c}/history`)).json()) as { events: { type: string; by: string; label?: string; to?: string }[] };
    expect(h.events.map((e) => e.type).sort()).toEqual(['assign', 'label_add', 'label_remove']);
    expect(h.events.find((e) => e.type === 'label_add')).toMatchObject({ by: 'an', label: 'Khiếu nại' });
    expect(h.events.find((e) => e.type === 'assign')).toMatchObject({ to: 'an' });
  });

  it('tối đa 8 thẻ cho mỗi hội thoại', async () => {
    const u = await mkUser('an', 'lead');
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    const app = appFor({ id: u });
    for (let i = 0; i < 8; i++) expect((await app.request(`/pk/conversations/${c}/labels/${await mkLabel(`t${i}`)}`, { method: 'PUT', ...json({ on: true }) })).status).toBe(200);
    expect((await app.request(`/pk/conversations/${c}/labels/${await mkLabel('t9')}`, { method: 'PUT', ...json({ on: true }) })).status).toBe(409);
  });

  it('chi tiết: SĐT và email tự nhận từ tin khách, ngày sinh và địa chỉ sửa được, tin trang không bị quét', async () => {
    const u = await mkUser('an', 'lead');
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    await addMsg(c, 'customer', 'Em là Lan, số 0912 345 678, mail lan@x.vn', '5 minutes');
    await addMsg(c, 'staff', 'Shop gọi 0990000005 nhé', '4 minutes');
    const app = appFor({ id: u });
    const r = await app.request(`/pk/conversations/${c}`);
    const j = (await r.json()) as { conversation: { customer_phone: string; customer_email: string; has_phone: boolean }; messages: unknown[]; role: string };
    expect(j.conversation).toMatchObject({ customer_phone: '0912345678', customer_email: 'lan@x.vn', has_phone: true });
    expect(j.messages).toHaveLength(2);
    expect((await app.request(`/pk/conversations/${c}/customer`, { method: 'PUT', ...json({ birthday: '12/03/1995', address: '1 Lê Lợi, Q1' }) })).status).toBe(200);
    const again = (await (await app.request(`/pk/conversations/${c}`)).json()) as { conversation: { customer_birthday: string; customer_address: string } };
    expect(again.conversation).toMatchObject({ customer_birthday: '12/03/1995', customer_address: '1 Lê Lợi, Q1' });
  });

  it('ghi chú: thêm, xoá chỉ người viết hoặc trưởng nhóm; nhật ký không chép nội dung', async () => {
    const [lead, a, b] = [await mkUser('lead', 'lead'), await mkUser('a'), await mkUser('b')];
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    const scoped = (id: number) => appFor({ id, role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }] });
    const noteId = ((await (await scoped(a).request(`/pk/conversations/${c}/notes`, { method: 'POST', ...json({ body: 'Khách hay đổi ý' }) })).json()) as { id: number }).id;
    expect((await scoped(a).request(`/pk/conversations/${c}/notes`, { method: 'POST', ...json({ body: '   ' }) })).status).toBe(400);
    const listed = (await (await scoped(b).request(`/pk/conversations/${c}/notes`)).json()) as { notes: { id: number; can_delete: boolean; user_name: string }[] };
    expect(listed.notes).toEqual([expect.objectContaining({ id: noteId, can_delete: false, user_name: 'a' })]);
    expect((await scoped(b).request(`/pk/conversations/${c}/notes/${noteId}`, { method: 'DELETE' })).status).toBe(403);
    expect((await scoped(a).request(`/pk/conversations/${c}/notes/${noteId}`, { method: 'DELETE' })).status).toBe(200);
    const again = ((await (await scoped(a).request(`/pk/conversations/${c}/notes`, { method: 'POST', ...json({ body: 'Ghi lại' }) })).json()) as { id: number }).id;
    expect((await appFor({ id: lead }).request(`/pk/conversations/${c}/notes/${again}`, { method: 'DELETE' })).status).toBe(200);
    const logs = await db.query<{ after: Record<string, unknown> | null }>("SELECT after FROM audit_log WHERE action='PK_NOTE_ADD'");
    expect(JSON.stringify(logs)).not.toContain('Khách hay đổi ý');
  });

  it('đánh dấu chưa đọc dùng chung cả đội: một người đánh dấu thì ai cũng thấy, một người mở ra thì gỡ cho mọi người', async () => {
    const [a, b] = [await mkUser('a', 'lead'), await mkUser('b', 'lead')];
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p, { status: 'staff', assignee: a });
    await addMsg(c, 'staff', 'Dạ em chào', '5 minutes'); // tin cuối là của trang: không có tin khách chưa đọc
    const [appA, appB] = [appFor({ id: a }), appFor({ id: b })];
    expect((await list(appA)).rows[0]!.unread).toBe(0);
    expect((await appA.request(`/pk/conversations/${c}/unread`, { method: 'POST' })).status).toBe(200);
    expect(Number((await list(appA)).rows[0]!.unread)).toBe(1);
    expect(Number((await list(appB)).rows[0]!.unread)).toBe(1);
    expect((await list(appB, 'unread=1')).ids).toEqual([c]);
    // Bình mở hội thoại: dấu của An cũng được gỡ
    await appB.request(`/pk/conversations/${c}/open`, { method: 'POST' });
    expect(Number((await list(appA)).rows[0]!.unread)).toBe(0);
    expect(Number((await list(appB)).rows[0]!.unread)).toBe(0);
    expect((await list(appA, 'unread=1')).ids).toEqual([]);
  });

  it('bình luận: một nhân viên mở đọc thì mọi tài khoản cùng hết chưa đọc; tin nhắn: mở xem vẫn chưa đọc ở mọi tài khoản; "Đánh dấu đã đọc toàn bộ" áp dụng cho cả đội', async () => {
    const [a, b] = [await mkUser('a', 'lead'), await mkUser('b', 'lead')];
    const p = await mkPage('SP·GVN');
    const comment = await mkConv(p, { source: 'comment', status: 'staff', customer: 'Bình luận' });
    const inbox = await mkConv(p, { status: 'staff', customer: 'Tin nhắn' });
    await addMsg(comment, 'customer', 'Việt Nam mãi đỉnh', '10 minutes');
    await addMsg(inbox, 'customer', 'Còn hàng không shop', '9 minutes');
    const [appA, appB] = [appFor({ id: a }), appFor({ id: b })];
    const unreadOf = async (app: Hono<AppEnv>, id: number): Promise<number> => Number((await list(app)).rows.find((r) => Number(r.id) === id)!.unread);
    expect([await unreadOf(appA, comment), await unreadOf(appB, comment)]).toEqual([1, 1]);
    // An mở bình luận ra xem, không trả lời: máy Bình cũng hết sáng
    await appA.request(`/pk/conversations/${comment}/open`, { method: 'POST' });
    expect([await unreadOf(appA, comment), await unreadOf(appB, comment)]).toEqual([0, 0]);
    expect([await unreadOf(appA, inbox), await unreadOf(appB, inbox)]).toEqual([1, 1]);
    // An mở tin nhắn ra xem, không trả lời: vẫn chưa đọc ở cả hai máy, kể cả máy An
    await appA.request(`/pk/conversations/${inbox}/open`, { method: 'POST' });
    expect([await unreadOf(appA, inbox), await unreadOf(appB, inbox)]).toEqual([1, 1]);
    // Khách bình luận tiếp: sáng lại ở cả hai
    await addMsg(comment, 'customer', 'Giá bao nhiêu', '0 seconds');
    expect([await unreadOf(appA, comment), await unreadOf(appB, comment)]).toEqual([1, 1]);
    // Bình bấm "Đánh dấu đã đọc toàn bộ" loại Bình luận: An cũng hết; tin nhắn không đụng tới
    const { markAllRead } = await import('../../src/server/pk-settings/tools.js');
    await appA.request(`/pk/conversations/${inbox}/unread`, { method: 'POST' });
    expect(await markAllRead(b, p, 'comment')).toBe(1);
    expect([await unreadOf(appA, comment), await unreadOf(appB, comment)]).toEqual([0, 0]);
    expect([await unreadOf(appA, inbox), await unreadOf(appB, inbox)]).toEqual([1, 1]);
    // Loại Tất cả: hết cả tin nhắn, gỡ luôn dấu chưa đọc
    expect(await markAllRead(b, p, 'all')).toBe(2);
    expect([await unreadOf(appA, inbox), await unreadOf(appB, inbox)]).toEqual([0, 0]);
    expect(Number((await db.one<{ n: string }>('SELECT count(*) AS n FROM conversation_unread_marks'))!.n)).toBe(0);
  });

  it('ai đang xem: ghi nhận khi mở, hết hạn sau 60 giây không hỏi lại; "đã xem" vẫn giữ người xem cuối', async () => {
    const [a, b] = [await mkUser('a', 'lead'), await mkUser('b', 'lead')];
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    await appFor({ id: a }).request(`/pk/conversations/${c}/open`, { method: 'POST' });
    const viewersFor = async (id: number) => (await list(appFor({ id }))).rows[0]!.viewers;
    expect(await viewersFor(b)).toEqual(['a']);
    expect(await viewersFor(a)).toEqual([]); // không tự thấy mình
    await db.query("UPDATE conversation_views SET seen_at = now() - interval '61 seconds' WHERE conversation_id=$1", [c]);
    expect(await viewersFor(b)).toEqual([]);
    const d = (await (await appFor({ id: b }).request(`/pk/conversations/${c}`)).json()) as { conversation: { last_viewer: string } };
    expect(d.conversation.last_viewer).toBe('a');
    await appFor({ id: a }).request(`/pk/conversations/${c}/view`, { method: 'POST' });
    expect(await viewersFor(b)).toEqual(['a']);
  });

  it('spam và chặn chỉ lưu cờ, không đổi trạng thái chia việc; bot vẫn không gửi khi nhân viên giữ', async () => {
    const [lead, holder] = [await mkUser('lead', 'lead'), await mkUser('giu')];
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p, { status: 'staff', assignee: holder });
    await db.query("UPDATE conversations SET assigned_at = now() WHERE id=$1", [c]);
    const app = appFor({ id: lead });
    const before = await db.one('SELECT status, assignee_user_id, assigned_at FROM conversations WHERE id=$1', [c]);
    expect((await app.request(`/pk/conversations/${c}/spam`, { method: 'PUT', ...json({ on: true }) })).status).toBe(200);
    expect((await app.request(`/pk/conversations/${c}/block`, { method: 'PUT', ...json({ on: true, reason: 'Quảng cáo rác' }) })).status).toBe(200);
    expect((await app.request(`/pk/conversations/${c}/star`, { method: 'PUT', ...json({ on: true }) })).status).toBe(200);
    await app.request(`/pk/conversations/${c}/open`, { method: 'POST' });
    await app.request(`/pk/conversations/${c}/unread`, { method: 'POST' });
    expect(await db.one('SELECT status, assignee_user_id, assigned_at FROM conversations WHERE id=$1', [c])).toEqual(before);
    const flags = await db.one<{ spam: boolean; blocked: boolean; reason: string }>('SELECT spam_reported_at IS NOT NULL AS spam, blocked_at IS NOT NULL AS blocked, block_reason AS reason FROM conversations WHERE id=$1', [c]);
    expect(flags).toEqual({ spam: true, blocked: true, reason: 'Quảng cáo rác' });
    const { inboxRepo } = await import('../../src/inbox/repo.js');
    expect(await inboxRepo.stillBotOwned(c)).toBe(false);
    await app.request(`/pk/conversations/${c}/block`, { method: 'PUT', ...json({ on: false }) });
    expect((await db.one<{ b: boolean }>('SELECT blocked_at IS NOT NULL AS b FROM conversations WHERE id=$1', [c]))!.b).toBe(false);
  });

  it('người ngoài phạm vi gian nhận 404 ở mọi route mới và không thấy hội thoại trong danh sách', async () => {
    const [lead, outsider] = [await mkUser('lead', 'lead'), await mkUser('ngoai')];
    const p = await mkPage('SP·GVN');
    await mkPage('FB·ABC', 'facebook');
    const c = await mkConv(p, { customer: 'Bí mật' });
    await addMsg(c, 'customer', 'tin riêng 0912345678', '1 minute');
    const l = await mkLabel('Mua hàng');
    const note = (await db.one<{ id: number }>("INSERT INTO conversation_notes (conversation_id, user_id, body) VALUES ($1,$2,'x') RETURNING id", [c, lead]))!.id;
    const out = appFor({ id: outsider, role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['FB·ABC'] }] });
    const noScope = appFor({ id: outsider, role: 'agent', scopes: [] });
    for (const app of [out, noScope]) {
      const calls: [string, string, unknown?][] = [
        ['GET', `/pk/conversations/${c}`],
        ['GET', `/pk/conversations/${c}/messages?before=1`],
        ['POST', `/pk/conversations/${c}/open`],
        ['POST', `/pk/conversations/${c}/view`],
        ['POST', `/pk/conversations/${c}/unread`],
        ['PUT', `/pk/conversations/${c}/star`, { on: true }],
        ['PUT', `/pk/conversations/${c}/labels/${l}`, { on: true }],
        ['GET', `/pk/conversations/${c}/history`],
        ['GET', `/pk/conversations/${c}/notes`],
        ['POST', `/pk/conversations/${c}/notes`, { body: 'hack' }],
        ['DELETE', `/pk/conversations/${c}/notes/${note}`],
        ['PUT', `/pk/conversations/${c}/customer`, { address: 'x' }],
        ['GET', `/pk/conversations/${c}/siblings`],
        ['GET', `/pk/conversations/${c}/staff`],
        ['PUT', `/pk/conversations/${c}/spam`, { on: true }],
        ['PUT', `/pk/conversations/${c}/block`, { on: true }],
        ['GET', `/pk/list?page_ids=${p}`],
        ['GET', `/pk/prefs?page_ids=${p}`],
        ['GET', `/pk/staff?page_ids=${p}`],
      ];
      for (const [method, url, body] of calls) {
        const r = await app.request(url, { method, ...(body ? json(body) : {}) });
        expect(r.status, `${method} ${url}`).toBe(404);
      }
      const all = await list(app);
      expect(all.ids).toEqual([]);
      expect(all.total).toBe(0);
    }
    // Không có dấu vết ghi: không sao, không dấu chưa đọc, không ghi chú mới, không sự kiện thẻ
    for (const t of ['conversation_stars', 'conversation_unread_marks', 'conversation_views', 'label_events']) {
      expect((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`))!.n, t).toBe(0);
    }
    expect((await db.one<{ n: number }>('SELECT count(*)::int AS n FROM conversation_notes'))!.n).toBe(1);
    expect((await db.one<{ has_phone: boolean }>('SELECT has_phone FROM conversations WHERE id=$1', [c]))!.has_phone).toBe(false); // chưa ai trong phạm vi mở nên chưa quét
  });

  it('hội thoại khác của khách: cùng mã khách hoặc cùng số điện thoại, chỉ trong phạm vi người xem', async () => {
    const lead = await mkUser('lead', 'lead');
    const [p1, p2] = [await mkPage('SP·GVN'), await mkPage('FB·ABC', 'facebook')];
    const a = await mkConv(p1, { extId: 'cust-1', customer: 'Lan' });
    const sameId = await mkConv(p1, { extId: 'cust-1', customer: 'Lan (bình luận)' });
    const samePhone = await mkConv(p2, { extId: 'fb-9', customer: 'Lan FB' });
    const stranger = await mkConv(p2, { extId: 'fb-10', customer: 'Người lạ' });
    await addMsg(a, 'customer', '0912345678', '5 minutes');
    await addMsg(samePhone, 'customer', 'số em 0912 345 678', '4 minutes');
    await addMsg(stranger, 'customer', 'xin chào', '3 minutes');
    const app = appFor({ id: lead });
    await list(app); // quét SĐT
    const r = (await (await app.request(`/pk/conversations/${a}/siblings`)).json()) as { conversations: { id: number }[] };
    expect(r.conversations.map((x) => Number(x.id)).sort((x, y) => x - y)).toEqual(sorted(sameId, samePhone));
    // Người chỉ có gian FB không thấy hội thoại bên Shopee trong danh sách hội thoại khác
    const fbOnly = appFor({ id: lead, role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['FB·ABC'] }] });
    const r2 = (await (await fbOnly.request(`/pk/conversations/${samePhone}/siblings`)).json()) as { conversations: { id: number }[] };
    expect(r2.conversations).toEqual([]);
  });

  it('danh sách nhân viên cho "Phân công": chỉ người có quyền với gian; trưởng nhóm được giao, chăm sóc khách chỉ tự nhận', async () => {
    const [lead, agentIn, agentOut] = [await mkUser('lead', 'lead'), await mkUser('trong'), await mkUser('ngoai')];
    const p = await mkPage('SP·GVN');
    const c = await mkConv(p);
    await db.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes) VALUES ($1,'agent',false,ARRAY['SP·GVN']), ($2,'agent',false,ARRAY['FB·ABC']), ($3,'lead',true,'{}')", [agentIn, agentOut, lead]);
    const r = (await (await appFor({ id: lead }).request(`/pk/conversations/${c}/staff`)).json()) as { staff: { id: number }[]; can_assign: boolean };
    expect(r.staff.map((s) => Number(s.id)).sort((x, y) => x - y)).toEqual(sorted(lead, agentIn));
    expect(r.can_assign).toBe(true);
    const me = (await (await appFor({ id: agentIn, role: 'agent', scopes: [{ role: 'agent', all: false, codes: ['SP·GVN'] }] }).request(`/pk/conversations/${c}/staff`)).json()) as { can_assign: boolean };
    expect(me.can_assign).toBe(false);
  });

  it('cài đặt của gian: đọc page_settings, chưa lưu thì mặc định', async () => {
    const lead = await mkUser('lead', 'lead');
    const p = await mkPage('SP·GVN');
    const app = appFor({ id: lead });
    const def = (await (await app.request(`/pk/prefs?page_ids=${p}`)).json()) as { prefs: Record<string, unknown> };
    expect(def.prefs).toMatchObject({ notify_browser: true, push_unread_top: true, enter_twice_next_unread: 'off', show_assignee: true });
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'enter_twice_next_unread','\"enter_twice\"'), ($1,'push_unread_top','true')", [p]);
    const set = (await (await app.request(`/pk/prefs?page_ids=${p}`)).json()) as { prefs: Record<string, unknown> };
    expect(set.prefs).toMatchObject({ enter_twice_next_unread: 'enter_twice', push_unread_top: true });
  });

  it('nguồn quảng cáo: referral (kèm tin, riêng), WhatsApp; giữ nguồn khi tin sau không có QC; lọc, danh sách nguồn, ảnh', async () => {
    const { parseMetaWebhook, metaToInbound } = await import('../../src/channels/meta/parse.js');
    const { parseWhatsappWebhook } = await import('../../src/channels/whatsapp/parse.js');
    const { inboxRepo } = await import('../../src/inbox/repo.js');
    const me = await mkUser('me', 'lead');
    const fb = await mkPage('FB·ABC', 'facebook');
    const wa = await mkPage('WA·1', 'whatsapp');
    const app = appFor({ id: me });
    const T = Date.parse('2026-12-03T01:00:00Z');
    const ingestMeta = async (page: number, entry: Record<string, unknown>) => {
      for (const e of parseMetaWebhook({ object: 'page', entry: [{ id: 'P1', time: T, messaging: [entry] }] }, 'APP')) await inboxRepo.ingest(page, metaToInbound(e));
    };
    const ctx = { ad_title: 'Whey sale 30%', photo_url: 'https://scontent.xx.fbcdn.net/a.jpg' };
    // 1) tin đầu kèm referral
    await ingestMeta(fb, { sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T, message: { mid: 'm1', text: 'giá?', referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'AD1', ads_context_data: ctx } } });
    // 2) referral riêng cho khách mới: tạo hội thoại, không tạo tin
    await ingestMeta(fb, { sender: { id: 'U2' }, recipient: { id: 'P1' }, timestamp: T, referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'AD2', ads_context_data: { ad_title: 'Creatine' } } });
    // 3) khách 1 nhắn tiếp không kèm quảng cáo: giữ nguồn
    await ingestMeta(fb, { sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T + 1000, message: { mid: 'm2', text: 'ok' } });
    // 4) khách không từ quảng cáo
    await ingestMeta(fb, { sender: { id: 'U3' }, recipient: { id: 'P1' }, timestamp: T, message: { mid: 'm3', text: 'chào' } });
    // 5) WhatsApp
    const waBody = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PN1' }, contacts: [{ wa_id: '84901234567', profile: { name: 'Lan' } }],
      messages: [{ id: 'wamid.1', from: '84901234567', timestamp: String(T / 1000), type: 'text', text: { body: 'hi' }, referral: { source_type: 'ad', source_id: 'AD3', headline: 'Combo', image_url: 'https://scontent.xx.fbcdn.net/b.jpg', ctwa_clid: 'x' } }] } }] }] };
    for (const m of parseWhatsappWebhook(waBody).messages) await inboxRepo.ingest(wa, m);

    const rows = await db.query<{ external_id: string; source_ref: { type: string; id: string; title?: string } | null; meta: Record<string, unknown> | null }>('SELECT external_id, source_ref, meta FROM conversations ORDER BY external_id');
    const by = Object.fromEntries(rows.map((r) => [r.external_id, r]));
    expect(by['m:U1']!.source_ref).toMatchObject({ type: 'ad', id: 'AD1', title: 'Whey sale 30%', platform: 'facebook' });
    expect(by['m:U1']!.meta).toMatchObject({ ad_id: 'AD1' });
    expect(by['m:U2']!.source_ref).toMatchObject({ type: 'ad', id: 'AD2', title: 'Creatine' });
    expect(by['m:U3']!.source_ref).toBeNull();
    expect(by['m:84901234567']!.source_ref).toMatchObject({ type: 'ad', id: 'AD3', platform: 'whatsapp' });
    // referral riêng không tạo tin; tin đầu mang meta quảng cáo
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.external_id='m:U2'"))!.n).toBe(0);
    expect((await db.one<{ meta: Record<string, unknown> }>("SELECT meta FROM messages WHERE external_id='m1'"))!.meta).toMatchObject({ ad_id: 'AD1', ad_title: 'Whey sale 30%' });

    const ids = async (qs: string) => (await list(app, qs)).rows.map((r) => r as unknown as { external_id?: string; from_ad: boolean; ad_title: string | null });
    const all = await ids('');
    expect(all.filter((r) => r.from_ad)).toHaveLength(3);
    expect((await ids('source=ads')).map((r) => r.ad_title).sort()).toEqual(['Combo', 'Creatine', 'Whey sale 30%']);
    expect((await ids('source=ads&source_ids=AD1,AD3')).map((r) => r.ad_title).sort()).toEqual(['Combo', 'Whey sale 30%']);
    expect(await ids('source=ads&source_ids=AD1,AD3&source_mode=and')).toEqual([]);
    expect(await ids('source=post')).toEqual([]); // mã quảng cáo không lẫn vào nguồn bài viết
    const src = (await (await app.request('/pk/sources')).json()) as { sources: unknown[]; ads: { id: string; title: string | null; n: number }[] };
    expect(src.sources).toEqual([]);
    expect(src.ads.map((a) => [a.id, a.title, a.n]).sort()).toEqual([['AD1', 'Whey sale 30%', 1], ['AD2', 'Creatine', 1], ['AD3', 'Combo', 1]]);
    // ảnh quảng cáo: qua route có kiểm; địa chỉ ngoài danh sách CDN thì 404
    const c1 = by['m:U1']!;
    const id1 = (await db.one<{ id: number }>("SELECT id FROM conversations WHERE external_id='m:U1'"))!.id;
    await db.query("UPDATE conversations SET source_ref = jsonb_set(source_ref, '{photo}', '\"https://evil.example.com/x.jpg\"') WHERE id=$1", [id1]);
    expect((await app.request(`/pk/conversations/${id1}/ad-photo`)).status).toBe(404);
    expect(c1).toBeDefined();
    // quảng cáo mới ghi đè nguồn cũ
    await ingestMeta(fb, { sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T + 5000, referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'AD9', ads_context_data: { ad_title: 'Mới' } } });
    expect((await db.one<{ id: string }>("SELECT source_ref->>'id' AS id FROM conversations WHERE id=$1", [id1]))!.id).toBe('AD9');
    // mọi lần bấm được ghi lại: lần đầu (AD1) vẫn còn sau khi nguồn gần nhất đổi sang AD9; webhook gửi lại không ghi trùng
    await ingestMeta(fb, { sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: T + 5000, referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'AD9', ads_context_data: { ad_title: 'Mới' } } });
    const touches = await db.query<{ ad_id: string }>('SELECT ad_id FROM conversation_ad_touches WHERE conversation_id=$1 ORDER BY at', [id1]);
    expect(touches.map((t) => t.ad_id)).toEqual(['AD1', 'AD9']);
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM conversation_ad_touches t JOIN conversations c ON c.id=t.conversation_id WHERE c.external_id='m:84901234567'"))!.n).toBe(1);
  });

  it('bot chuyển cho nhân viên: hội thoại nổi lên đầu danh sách, còn chưa đọc tới khi có người trả lời, khung chat có dòng báo', async () => {
    const { inboxRepo } = await import('../../src/inbox/repo.js');
    const a = await mkUser('a', 'lead');
    const p = await mkPage('SP·GVN');
    const older = await mkConv(p);
    await addMsg(older, 'customer', 'Ship tới Hà Giang bao nhiêu', '10 minutes');
    const newer = await mkConv(p);
    await addMsg(newer, 'customer', 'Alo shop', '1 minute');
    const app = appFor({ id: a });
    await app.request(`/pk/conversations/${older}/open`, { method: 'POST' });
    const rows = async (): Promise<{ id: number; unread: number; status: string }[]> =>
      ((await (await app.request('/pk/list?')).json()) as { conversations: { id: number; unread: number; status: string }[] }).conversations.map((c) => ({ id: Number(c.id), unread: Number(c.unread), status: c.status }));
    // Tin nhắn đã mở xem nhưng chưa ai trả lời: vẫn chưa đọc
    expect(await rows()).toEqual([{ id: newer, unread: 1, status: 'bot' }, { id: older, unread: 1, status: 'bot' }]);

    expect(await inboxRepo.botHandoff(older, 'câu trả lời chưa qua kiểm tra')).toBe(true);
    expect(await rows()).toEqual([{ id: older, unread: 1, status: 'staff' }, { id: newer, unread: 1, status: 'bot' }]);
    const detail = (await (await app.request(`/pk/conversations/${older}`)).json()) as { conversation: { handoff_note: string; waiting_since: string | null }; notices: { kind: string; note: string; at: string }[] };
    expect(detail.notices.map((n) => [n.kind, n.note])).toEqual([['bot_handoff', 'câu trả lời chưa qua kiểm tra']]);
    expect(detail.conversation.handoff_note).toBe('câu trả lời chưa qua kiểm tra');
    expect(detail.conversation.waiting_since).not.toBeNull();
    // Mở ra xem chưa đủ, nhân viên trả lời mới hết chưa đọc; tin khách mới ở hội thoại khác lại lên trên
    await app.request(`/pk/conversations/${older}/open`, { method: 'POST' });
    expect((await rows()).find((r) => r.id === older)!.unread).toBe(1);
    await db.query("INSERT INTO messages (conversation_id, sender, staff_user_id, text, at, created_at) VALUES ($1,'staff',$2,'Dạ ship Hà Giang 35k ạ', now(), now())", [older, a]);
    expect((await rows()).find((r) => r.id === older)!.unread).toBe(0);
    await addMsg(newer, 'customer', 'Còn hàng không', '0 seconds');
    await db.query('UPDATE conversations SET last_message_at = now() + interval \'1 second\' WHERE id=$1', [newer]);
    expect((await rows())[0]!.id).toBe(newer);
    // Việc tự động không xong (luật bình luận) cũng để lại dòng báo; hội thoại nhân viên đang giữ thì không ghi thêm
    expect(await inboxRepo.handoffToStaff(newer, 'Luật bình luận: gửi không được')).toBe(true);
    expect(await inboxRepo.handoffToStaff(newer, 'lần hai')).toBe(false);
    expect((await db.query('SELECT 1 FROM conversation_notices WHERE conversation_id=$1', [newer])).length).toBe(1);
  });

  it('bật bot cho gian: hội thoại nhân viên đang giữ hoặc đã xong về bot từ tin tiếp theo của khách, khách đang chờ vẫn nằm trong Chờ nhân viên', async () => {
    const { inboxRepo } = await import('../../src/inbox/repo.js');
    const { pageRoutes } = await import('../../src/server/api/pages.js');
    const admin = await mkUser('admin', 'admin');
    const p = await mkPage('SP·GVN');
    const other = await mkPage('SP·KHC');
    const bot = (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source) VALUES ('Bot thử','Gymplaza','none') RETURNING id"))!.id;
    await db.query("UPDATE pages SET bot_id=$2, mode_inbox='off', mode_comment='off', mode_private_reply='off' WHERE id = ANY($1::bigint[])", [[p, other], bot]);
    const held = await mkConv(p, { status: 'staff', assignee: admin });
    const waiting = await mkConv(p, { status: 'staff' });
    await db.query('UPDATE conversations SET waiting_since = now() WHERE id=$1', [waiting]);
    const done = await mkConv(p, { status: 'closed' });
    await db.query("UPDATE conversations SET closed_from='staff' WHERE id=$1", [done]);
    const botOwned = await mkConv(p);
    const comment = await mkConv(p, { status: 'staff', source: 'comment' });
    const elsewhere = await mkConv(other, { status: 'staff' });
    const flags = async (): Promise<Record<number, boolean>> =>
      Object.fromEntries((await db.query<{ id: number; f: boolean }>('SELECT id, bot_takes_next AS f FROM conversations')).map((r) => [Number(r.id), r.f]));

    const app = new Hono<AppEnv>();
    app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
    app.use('*', async (c, next) => (c.set('user', { id: admin, username: 'admin', display_name: 'Admin', role: 'admin', scopes: [] }), next()));
    app.route('/pages', pageRoutes);
    const patch = async (body: unknown): Promise<{ bot_takes_over?: number }> => {
      const r = await app.request(`/pages/${p}`, { method: 'PATCH', ...json(body) });
      expect(r.status).toBe(200);
      return (await r.json()) as { bot_takes_over?: number };
    };

    // Chế độ tin nhắn từ Tắt sang Nháp: bot bắt đầu chạy ở kênh tin nhắn
    expect((await patch({ mode_inbox: 'draft' })).bot_takes_over).toBe(2);
    expect(await flags()).toEqual({ [held]: true, [waiting]: true, [done]: true, [botOwned]: false, [comment]: false, [elsewhere]: false });
    // Không đổi trạng thái ngay: khách đang chờ vẫn nằm trong Chờ nhân viên, người giữ vẫn giữ
    const st = await db.query<{ id: number; status: string; w: boolean }>('SELECT id, status, waiting_since IS NOT NULL AS w FROM conversations WHERE id = ANY($1::bigint[]) ORDER BY id', [[held, waiting, done]]);
    expect(st.map((r) => [r.status, r.w])).toEqual([['staff', false], ['staff', true], ['closed', false]]);
    // Nháp sang Tự gửi: bot vốn đang chạy, không đánh dấu lại
    expect((await patch({ mode_inbox: 'auto', confirm_auto: true })).bot_takes_over).toBe(0);

    // Nhân viên trả lời hoặc nhận lại thì cờ tắt: họ giữ hội thoại như thường
    expect(await inboxRepo.claimForReply(held, admin, true)).toBe(true);
    await inboxRepo.setStatus(waiting, 'staff', { assignee: admin });
    expect(await flags()).toMatchObject({ [held]: false, [waiting]: false, [done]: true });
    // Hội thoại nhân viên đã xong: khách nhắn lại thì về bot (không có cờ thì về Chờ nhân viên)
    expect(await inboxRepo.reopenByCustomer(done)).toBe('bot');
    expect((await flags())[done]).toBe(false);

    // Tắt gian rồi bật lại: kênh tin nhắn chạy lại, hội thoại nhân viên đang giữ được đánh dấu lần nữa; kênh bình luận vẫn tắt
    await patch({ enabled: false });
    expect((await patch({ enabled: true, confirm_auto: true })).bot_takes_over).toBe(2);
    expect(await flags()).toMatchObject({ [held]: true, [waiting]: true, [comment]: false, [elsewhere]: false });
  });

  it('qua 0:00: chỉ gian đang chạy bot được đánh dấu; gian tắt, kênh tắt, chưa gắn bot và Zalo cá nhân thì giữ nguyên', async () => {
    const { inboxRepo } = await import('../../src/inbox/repo.js');
    const bot = (await db.one<{ id: number }>("INSERT INTO bots (name, brand, price_source) VALUES ('Bot thử','Gymplaza','none') RETURNING id"))!.id;
    const mk = async (code: string, set: string, platform = 'shopee'): Promise<number> => {
      const id = await mkPage(code, platform);
      await db.query(`UPDATE pages SET bot_id=$2, mode_inbox='auto', mode_comment='off', mode_private_reply='off' WHERE id=$1`, [id, bot]);
      if (set) await db.query(`UPDATE pages SET ${set} WHERE id=$1`, [id]);
      return id;
    };
    const running = await mk('SP·RUN', '');
    const off = await mk('SP·OFF', 'enabled=false');
    const modeOff = await mk('SP·MOD', "mode_inbox='off'");
    const noBot = await mk('SP·NOB', 'bot_id=NULL');
    const zalo = await mk('ZL·CN', "platform='zalo_personal'");
    const held = await mkConv(running, { status: 'staff' });
    const done = await mkConv(running, { status: 'closed' });
    await db.query("UPDATE conversations SET closed_from='staff' WHERE id=$1", [done]);
    const comment = await mkConv(running, { status: 'staff', source: 'comment' });
    const botOwned = await mkConv(running);
    const others = [await mkConv(off, { status: 'staff' }), await mkConv(modeOff, { status: 'staff' }), await mkConv(noBot, { status: 'staff' }), await mkConv(zalo, { status: 'staff' })];

    expect(await inboxRepo.releaseHeldToBot()).toBe(1);
    const flagged = (await db.query<{ id: number }>('SELECT id FROM conversations WHERE bot_takes_next ORDER BY id')).map((r) => Number(r.id));
    expect(flagged).toEqual([held, done]);
    expect(flagged).not.toContain(comment);
    expect(flagged).not.toContain(botOwned);
    for (const o of others) expect(flagged).not.toContain(o);
    // Chạy lại trong ngày không đánh dấu thêm; trạng thái và người giữ không đổi
    expect(await inboxRepo.releaseHeldToBot()).toBe(0);
    expect((await db.one<{ status: string }>('SELECT status FROM conversations WHERE id=$1', [held]))!.status).toBe('staff');
  });

  it('bài đặt "Bỏ qua bình luận": bình luận của bài không hiện ở danh sách và không tính vào số đếm; lọc đích danh theo bài thì vẫn xem được; bỏ tích thì hiện lại', async () => {
    const me = await mkUser('me', 'lead');
    const p = await mkPage('FB·GVDD', 'facebook');
    const app = appFor({ id: me });
    const viral = await mkConv(p, { source: 'comment', meta: { post_id: '352_viral' }, customer: 'Bình luận bài lấy tương tác' });
    const normal = await mkConv(p, { source: 'comment', meta: { post_id: '352_sp' }, customer: 'Hỏi giá' });
    const chat = await mkConv(p, { customer: 'Nhắn tin' });
    for (const c of [viral, normal, chat]) await addMsg(c, 'customer', 'xin giá', '5 minutes');
    expect((await list(app)).ids).toEqual(sorted(viral, normal, chat));
    await db.query("INSERT INTO post_prefs (page_id, post_ref, ignored) VALUES ($1,'352_viral', true)", [p]);
    expect((await list(app)).ids).toEqual(sorted(normal, chat));
    expect((await list(app, 'unread=1')).ids).toEqual(sorted(normal, chat));
    expect((await list(app, 'kind=comment')).ids).toEqual([normal]);
    expect((await list(app, 'source=post&source_ids=352_viral')).ids).toEqual([viral]);
    const { postIgnored } = await import('../../src/inbox/ignored-posts.js');
    expect(await postIgnored(p, '352_viral')).toBe(true);
    expect(await postIgnored(p, '352_sp')).toBe(false);
    await db.query("UPDATE post_prefs SET ignored=false WHERE post_ref='352_viral'");
    expect((await list(app)).ids).toEqual(sorted(viral, normal, chat));
  });

  it('người khác (hoặc bot) đã trả lời thì hội thoại hết chưa đọc với mọi người, tới khi khách nhắn tiếp', async () => {
    const a = await mkUser('an', 'lead');
    const b = await mkUser('binh', 'lead');
    const p = await mkPage('FB·GV', 'facebook');
    const c = await mkConv(p, { status: 'staff', customer: 'Khách' });
    const appA = appFor({ id: a });
    const unreadOf = async (app: Hono<AppEnv>): Promise<number> => (await list(app)).rows.find((r) => Number(r.id) === c)!.unread;
    await addMsg(c, 'customer', 'Giá whey sao shop', '30 minutes');
    // An đã mở hội thoại từ trước (mốc đọc chung của đội), rồi khách nhắn thêm: cả hai cùng thấy đúng một tin chưa đọc
    await db.query("UPDATE conversations SET team_read_at = now() - interval '20 minutes' WHERE id=$1", [c]);
    await addMsg(c, 'customer', 'Còn vị socola không', '10 minutes');
    expect(await unreadOf(appA)).toBe(1);
    expect(await unreadOf(appFor({ id: b }))).toBe(1);
    // Bình trả lời khách: máy An hết sáng dù An chưa mở lại
    await db.query("INSERT INTO messages (conversation_id, sender, staff_user_id, text, at, created_at) VALUES ($1,'staff',$2,'Dạ còn ạ', now() - interval '5 minutes', now() - interval '5 minutes')", [c, b]);
    expect(await unreadOf(appA)).toBe(0);
    expect(await unreadOf(appFor({ id: b }))).toBe(0);
    // Tin gửi lỗi và tin lịch sử kéo về không tính là đã trả lời
    await addMsg(c, 'customer', 'Ship Đà Nẵng mấy ngày', '3 minutes');
    await db.query("INSERT INTO messages (conversation_id, sender, staff_user_id, text, send_status, at) VALUES ($1,'staff',$2,'lỗi mạng','failed', now())", [c, b]);
    await db.query(`INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'staff','tin cũ kéo về','{"backfill":true}', now() - interval '3 days')`, [c]);
    expect(await unreadOf(appA)).toBe(1);
  });

  it('tin tự động của Meta: không tính là đã trả lời, không làm hết chưa đọc; khách bấm nút thì hội thoại về lại bot', async () => {
    const { metaAutoRepo } = await import('../../src/inbox/meta-auto.js');
    const me = await mkUser('me', 'lead');
    const p = await mkPage('FB·GVDD', 'facebook');
    const c = await mkConv(p, { status: 'bot', customer: 'Dũng', extId: 'psid-1' });
    await db.query('UPDATE conversations SET last_message_at=NULL, last_customer_at=NULL WHERE id=$1', [c]);
    const app = appFor({ id: me });
    const add = async (sender: string, text: string, secAgo: number, ext: string, meta: unknown = null): Promise<number> => {
      const id = Number((await db.one<{ id: number }>(
        "INSERT INTO messages (conversation_id, external_id, sender, text, meta, at, created_at) VALUES ($1,$2,$3,$4,$5::jsonb, now() - make_interval(secs => $6), now() - make_interval(secs => $6)) RETURNING id",
        [c, ext, sender, text, meta ? JSON.stringify(meta) : null, secAgo],
      ))!.id);
      // Đường ghi thật (ingest) cập nhật mốc theo mọi tin, kể cả tin tự động chưa được nhận ra
      await db.query(
        `UPDATE conversations SET last_message_at = GREATEST(COALESCE(last_message_at, now() - make_interval(secs => $2)), now() - make_interval(secs => $2)), last_preview=$3,
           last_customer_at = CASE WHEN $4 THEN now() - make_interval(secs => $2) ELSE last_customer_at END WHERE id=$1`,
        [c, secAgo, text, sender === 'customer'],
      );
      return id;
    };
    // Lời chào quảng cáo về trước, làm hội thoại thành "nhân viên đã trả lời trên sàn"
    const greet = await add('staff', 'Dạ Gymplaza gửi giá PVL ISO Gold: hũ 840 g 1.640.000 đ', 62, 'm-greet');
    await db.query("UPDATE conversations SET status='staff', handoff_note='nhân viên đã trả lời trên sàn' WHERE id=$1", [c]);
    const notice = await add('staff', 'Dũng đã trả lời tin nhắn chào mừng tự động của bạn.', 61, 'm-notice');
    await metaAutoRepo.flagAuto(notice);
    const tap = await add('customer', 'Mình lấy hũ 840 g', 60, 'm-tap');
    // Khách bấm nút: lời chào nằm sát dòng báo của Meta nên được gắn cờ, hội thoại về bot
    expect(await metaAutoRepo.releaseAutoTakeover(c)).toBe(true);
    expect((await db.one<{ status: string; handoff_note: string | null }>('SELECT status, handoff_note FROM conversations WHERE id=$1', [c]))).toEqual({ status: 'bot', handoff_note: null });
    expect((await db.one<{ auto: string | null }>("SELECT meta->>'auto' AS auto FROM messages WHERE id=$1", [greet]))!.auto).toBe('meta');
    // Tin nhân viên gửi qua công cụ bên ngoài nằm sát dòng báo của Meta: không bị gắn cờ theo tin bên cạnh
    const tool = await add('staff', 'Dạ em gửi anh bảng giá ạ', 61, 'm-tool');
    await db.query(`UPDATE messages SET meta = '{"app_id":"1786900588087828"}'::jsonb WHERE id=$1`, [tool]);
    await metaAutoRepo.flagNeighbours(c);
    expect((await db.one<{ auto: string | null }>("SELECT meta->>'auto' AS auto FROM messages WHERE id=$1", [tool]))!.auto).toBeNull();
    await db.query('DELETE FROM messages WHERE id=$1', [tool]);
    // Câu trả lời soạn sẵn về 1 giây sau tin khách: tự động theo thời điểm
    const answer = await add('staff', 'Dạ hũ 840 g 1.640.000 đ, anh/chị chọn vị ạ', 59, 'm-answer');
    expect(await metaAutoRepo.isAutoByTiming(c, answer, new Date(Date.now() - 59_000).toISOString())).toBe(true);
    await metaAutoRepo.flagAuto(answer);
    await metaAutoRepo.recomputeMarks(c);
    // Mốc hội thoại theo tin khách: vẫn là chưa trả lời, vẫn chưa đọc, dòng xem trước là câu của khách
    const row = (await list(app, 'kind=message&unanswered=newest')).rows.find((r) => Number(r.id) === c) as unknown as { unread: number; last_preview: string } | undefined;
    expect(row).toMatchObject({ unread: 1, last_preview: 'Mình lấy hũ 840 g' });
    // Chi tiết hội thoại trả cờ tự động cho khung chat
    const detail = (await (await app.request(`/pk/conversations/${c}`)).json()) as { messages: { id: number; auto: string | null }[] };
    expect(detail.messages.filter((m) => m.auto === 'meta').map((m) => Number(m.id)).sort()).toEqual([greet, notice, answer].sort());
    expect(detail.messages.find((m) => Number(m.id) === tap)!.auto).toBeNull();
    // Đọc lại từ Meta: tin tự động còn thiếu được ghi một lần, không ghi trùng, không đổi mốc hội thoại
    expect(await metaAutoRepo.insertAutoMessage(c, { externalId: 'm-answer-2', text: 'Dạ hũ 1,81 kg 3.100.000 đ', at: new Date().toISOString(), attachments: [] })).toBe(true);
    expect(await metaAutoRepo.insertAutoMessage(c, { externalId: 'm-answer-2', text: 'Dạ hũ 1,81 kg 3.100.000 đ', at: new Date().toISOString(), attachments: [] })).toBe(false);
    expect((await list(app, 'kind=message&unanswered=newest')).ids).toContain(c);
    // Tin botHub đang gửi dở cùng nội dung thì không ghi thêm bản sao
    await db.query("INSERT INTO messages (conversation_id, sender, text, send_status, at) VALUES ($1,'bot','Dạ shop ở Tôn Thất Tùng ạ','sending', now())", [c]);
    expect(await metaAutoRepo.insertAutoMessage(c, { externalId: 'm-own', text: 'Dạ shop ở Tôn Thất Tùng ạ', at: new Date().toISOString(), attachments: [] })).toBe(false);
    expect(await metaAutoRepo.autoSyncWanted(c)).toBe(false); // đã quá 6 tin và không có lượt bấm quảng cáo
    // Nhân viên thật đã trả lời trên sàn trong 7 ngày: hội thoại nhân viên giữ không bị trả về bot
    await add('staff', 'Dạ anh ở khu vực nào ạ', 10, 'm-human');
    await db.query("UPDATE conversations SET status='staff', handoff_note='nhân viên đã trả lời trên sàn' WHERE id=$1", [c]);
    expect(await metaAutoRepo.releaseAutoTakeover(c)).toBe(false);
  });
  describe('tự động lưu ngày sinh khi quét liên hệ', () => {
    const birthday = async (c: number): Promise<string | null> => (await db.one<{ b: string | null }>('SELECT customer_birthday AS b FROM conversations WHERE id=$1', [c]))!.b;
    const enable = (page: number): Promise<unknown> => db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'auto_save_birthday','true')", [page]);

    it('gian bật: điền ô trống từ tin có từ khoá; tin không có từ khoá thì bỏ qua', async () => {
      const u = await mkUser('an', 'admin');
      const p = await mkPage('SP·A');
      await enable(p);
      const has = await mkConv(p);
      const without = await mkConv(p);
      await addMsg(has, 'customer', 'sinh nhật mình 12/03/1995 nha');
      await addMsg(without, 'customer', 'giao ngày 12/03/2026 giúp mình');
      await list(appFor({ id: u, role: 'admin' }));
      expect(await birthday(has)).toBe('12/03/1995');
      expect(await birthday(without)).toBeNull();
    });

    it('gian tắt (chưa lưu hay lưu false): không hội thoại nào bị đổi', async () => {
      const u = await mkUser('an', 'admin');
      const off = await mkPage('SP·B');
      const explicit = await mkPage('SP·C');
      await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'auto_save_birthday','false')", [explicit]);
      const a = await mkConv(off);
      const b = await mkConv(explicit);
      await addMsg(a, 'customer', 'sinh nhật 12/03/1995');
      await addMsg(b, 'customer', 'sinh nhật 12/03/1995');
      await list(appFor({ id: u, role: 'admin' }));
      expect(await birthday(a)).toBeNull();
      expect(await birthday(b)).toBeNull();
    });

    it('ô đã có giá trị thì giữ nguyên, kể cả khi khách nhắn ngày khác', async () => {
      const u = await mkUser('an', 'admin');
      const p = await mkPage('SP·D');
      await enable(p);
      const c = await mkConv(p);
      await db.query("UPDATE conversations SET customer_birthday='01/01/1980' WHERE id=$1", [c]);
      await addMsg(c, 'customer', 'sinh nhật 12/03/1995');
      await list(appFor({ id: u, role: 'admin' }));
      expect(await birthday(c)).toBe('01/01/1980');
    });
  });
});
