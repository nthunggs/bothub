// Kiểm Bài viết trên Postgres thật (bản tạm tự dựng): dựng danh sách bài từ hội thoại bình luận, lọc, sắp xếp, tìm, chủ đề, cờ, CSV, phạm vi và quyền.
// Không có `initdb` và `postgres` trên máy thì bỏ qua cả file. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { extractPhones } from '../../src/server/pk-posts/phone.js';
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
let routes: typeof import('../../src/server/api/pk/posts.js').pkPostsRoutes;
let n = 0;

async function mkUser(): Promise<number> {
  return (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ($1,'U','agent') RETURNING id", [`u-${++n}`]))!.id;
}
async function mkPage(code: string, platform = 'facebook'): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO pages (pancake_page_id, name, platform, code) VALUES ($1,$2,$3,$4) RETURNING id', [`pg-${++n}`, `Gian ${code}`, platform, code]))!.id;
}
/** Một hội thoại bình luận của một bài, kèm các bình luận khách (text, số phút trước). */
async function mkThread(pageId: number, meta: Record<string, string> | null, comments: [string, number][], name = 'Khách A', source = 'comment'): Promise<number> {
  const c = (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, meta) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id",
    [pageId, `c:${++n}`, source, name, meta ? JSON.stringify(meta) : null],
  ))!.id;
  for (const [text, minAgo] of comments) {
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer',$2, now() - ($3 || ' minutes')::interval)", [c, text, String(minAgo)]);
  }
  return c;
}

function asUser(role: AuthUser['role'], codes: string[] = []): Hono<AppEnv> {
  const a = new Hono<AppEnv>();
  a.onError((err, c) => (err instanceof HttpError ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  a.use('*', async (c, next) => {
    c.set('user', { id: 1, username: 'u', display_name: 'U', role, scopes: codes.length ? [{ role: role === 'admin' || role === 'manager' ? 'lead' : role === 'reviewer' ? 'lead' : role, all: false, codes }] : [] });
    await next();
  });
  a.route('/', routes);
  return a;
}
const send = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

interface Item { post_ref: string; page_id: number; sample_conversation_id: number; comment_count: number; phone_count: number; conversation_count: number; kind: string; topic: string | null; ignored: boolean; hidden_comments: string; url: string | null; can_write: boolean; can_export_phones: boolean; can_export_comments: boolean }
async function list(a: Hono<AppEnv>, qs: string): Promise<{ items: Item[]; total: number; topics: { topic: string; posts: number }[] }> {
  const res = await a.request(`/?${qs}`);
  expect(res.status).toBe(200);
  return (await res.json()) as never;
}
const refs = (r: { items: Item[] }): string[] => r.items.map((i) => i.post_ref);

describe.skipIf(!bin)('Bài viết trên Postgres thật', () => {
  let p1 = 0;
  let p2 = 0;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pg-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('013_pk_posts.sql');
    routes = (await import('../../src/server/api/pk/posts.js')).pkPostsRoutes;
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
    await db.query('TRUNCATE users, pages, audit_log RESTART IDENTITY CASCADE');
    n = 0;
    await mkUser();
    p1 = await mkPage('SP·AAA');
    p2 = await mkPage('TT·BBB', 'tiktok');
    // Facebook: bài FB1 có 2 hội thoại, 4 bình luận, 2 có SĐT; bài FB2 1 bình luận không SĐT; IG gửi media_id
    await mkThread(p1, { post_id: 'FB1' }, [['Giá bao nhiêu?', 300], ['Gọi em 0912 345 678 nhé', 200]]);
    await mkThread(p1, { post_id: 'FB1' }, [['ib mình +84 987-654-321', 100], ['ok', 90]], 'Khách B');
    await mkThread(p1, { post_id: 'FB2' }, [['đẹp quá', 10]], 'Khách C');
    await mkThread(p1, { media_id: 'IG9' }, [['còn hàng không', 5], ['0399999999', 4], ['0399999999 lần nữa', 3]], 'Khách D');
    // Ngoài danh sách: hội thoại bình luận không có mã bài, và hội thoại tin nhắn có post_id
    await mkThread(p1, null, [['không biết bài nào', 1]]);
    await mkThread(p1, { post_id: 'INBOX1' }, [['tin nhắn thường', 1]], 'Khách E', 'inbox');
    // TikTok: video
    await mkThread(p2, { video_id: 'V1' }, [['video hay 0910000006', 20], ['x', 19]], 'Khách F');
  });

  it('dựng danh sách bài từ hội thoại bình luận: đếm bình luận, SĐT, hội thoại; bỏ hội thoại không mã bài và tin nhắn', async () => {
    const r = await list(asUser('admin'), `page_ids=${p1}&sort=most_comments`);
    expect(r.total).toBe(3);
    expect(r.items.map((i) => [i.post_ref, i.comment_count, i.phone_count, i.conversation_count, i.kind])).toEqual([
      ['FB1', 4, 2, 2, 'post'],
      ['IG9', 3, 2, 1, 'post'],
      ['FB2', 1, 0, 1, 'post'],
    ]);
    expect(r.items[0]!.url).toBe('https://www.facebook.com/FB1');
    // Mỗi bài kèm mã một hội thoại bình luận (dạng số) để giao diện hỏi nội dung và ảnh bài
    for (const i of r.items) expect(Number.isInteger(i.sample_conversation_id) && i.sample_conversation_id > 0).toBe(true);
  });

  it('đếm SĐT trong SQL khớp bộ nhận SĐT của JS', async () => {
    const texts = ['Gọi em 0912 345 678 nhé', 'ib mình +84 987-654-321', 'ok', 'mã 109123456789', '0399999999', 'giá 1200000', '84912345678', '0212345678'];
    const c = await mkThread(p1, { post_id: 'SAME' }, texts.map((t, i) => [t, 50 + i] as [string, number]));
    void c;
    const r = await list(asUser('admin'), `page_ids=${p1}&q=SAME`);
    expect(r.items[0]!.phone_count).toBe(texts.filter((t) => extractPhones(t).length > 0).length);
  });

  it('gộp nhiều gian; video TikTok có kind video và lọc type=video', async () => {
    const all = await list(asUser('admin'), `page_ids=${p1},${p2}`);
    expect(all.total).toBe(4);
    const v = await list(asUser('admin'), `page_ids=${p1},${p2}&type=video`);
    expect(refs(v)).toEqual(['V1']);
    expect(v.items[0]).toMatchObject({ kind: 'video', url: 'https://www.tiktok.com/@_/video/V1', phone_count: 1, comment_count: 2 });
  });

  it('sắp xếp 5 kiểu', async () => {
    const a = asUser('admin');
    const q = (s: string) => list(a, `page_ids=${p1}&sort=${s}`).then(refs);
    expect(await q('latest')).toEqual(['IG9', 'FB2', 'FB1']);
    expect(await q('most_comments')).toEqual(['FB1', 'IG9', 'FB2']);
    expect(await q('least_comments')).toEqual(['FB2', 'IG9', 'FB1']);
    expect((await q('most_phones')).slice(0, 2).sort()).toEqual(['FB1', 'IG9']);
    expect((await q('least_phones'))[0]).toBe('FB2');
  });

  it('tìm theo nội dung bình luận, mã bài, chủ đề; ký tự % và _ không là ký tự đại diện', async () => {
    const a = asUser('admin');
    expect(refs(await list(a, `page_ids=${p1}&q=${encodeURIComponent('còn hàng')}`))).toEqual(['IG9']);
    expect(refs(await list(a, `page_ids=${p1}&q=FB2`))).toEqual(['FB2']);
    expect((await list(a, `page_ids=${p1}&q=${encodeURIComponent('%')}`)).total).toBe(0);
    expect((await list(a, `page_ids=${p1}&q=${encodeURIComponent('_')}`)).total).toBe(0);
    await a.request('/', send('PATCH', { page_id: p1, ref: 'FB2', topic: 'Khuyến mãi' }));
    expect(refs(await list(a, `page_ids=${p1}&q=${encodeURIComponent('khuyến')}`))).toEqual(['FB2']); // không phân biệt hoa thường chữ không dấu
  });

  it('lọc theo khoảng ngày chỉ tính bình luận trong khoảng', async () => {
    await mkThread(p1, { post_id: 'OLD' }, [['bài cũ', 60 * 24 * 10]]);
    const day = (offsetDays: number): string => new Date(Date.now() + 7 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
    const a = asUser('admin');
    const recent = await list(a, `page_ids=${p1}&from=${day(-1)}&to=${day(0)}&sort=most_comments`);
    expect(refs(recent)).toEqual(['FB1', 'IG9', 'FB2']);
    const old = await list(a, `page_ids=${p1}&from=${day(-11)}&to=${day(-9)}`);
    expect(refs(old)).toEqual(['OLD']);
    expect((await list(a, `page_ids=${p1}&from=${day(1)}`)).total).toBe(0);
  });

  it('chủ đề: gắn, đổi, gỡ, lọc theo chủ đề, danh sách chủ đề kèm số bài', async () => {
    const a = asUser('lead', ['SP·AAA']);
    for (const [ref, topic] of [['FB1', 'Khuyến mãi'], ['FB2', 'Khuyến mãi'], ['IG9', 'Hỏi hàng']] as const) {
      const res = await a.request('/', send('PATCH', { page_id: p1, ref, topic }));
      expect(res.status).toBe(200);
    }
    const r = await list(a, `page_ids=${p1}&topics=${encodeURIComponent('Khuyến mãi')}&sort=most_comments`);
    expect(refs(r)).toEqual(['FB1', 'FB2']);
    expect(r.topics).toEqual([{ topic: 'Hỏi hàng', posts: 1 }, { topic: 'Khuyến mãi', posts: 2 }]);
    expect(refs(await list(a, `page_ids=${p1}&topics=${encodeURIComponent('Khuyến mãi|Hỏi hàng')}`)).sort()).toEqual(['FB1', 'FB2', 'IG9']);
    await a.request('/', send('PATCH', { page_id: p1, ref: 'FB1', topic: null }));
    expect(refs(await list(a, `page_ids=${p1}&topics=${encodeURIComponent('Khuyến mãi')}`))).toEqual(['FB2']);
  });

  it('bỏ qua / ẩn bình luận: lưu cờ, lọc 4 nhóm, đổi một cờ không xoá cờ kia, có nhật ký', async () => {
    const a = asUser('lead', ['SP·AAA']);
    await a.request('/', send('PATCH', { page_id: p1, ref: 'FB1', ignored: true }));
    await a.request('/', send('PATCH', { page_id: p1, ref: 'FB1', hidden_comments: 'phone' }));
    await a.request('/', send('PATCH', { page_id: p1, ref: 'FB2', hidden_comments: 'all' }));
    const fb1 = (await list(a, `page_ids=${p1}&q=FB1`)).items[0]!;
    expect(fb1).toMatchObject({ ignored: true, hidden_comments: 'phone' });
    expect(refs(await list(a, `page_ids=${p1}&hide=hidden&sort=most_comments`))).toEqual(['FB1', 'FB2']);
    expect(refs(await list(a, `page_ids=${p1}&hide=visible`))).toEqual(['IG9']);
    expect(refs(await list(a, `page_ids=${p1}&ignore=ignored`))).toEqual(['FB1']);
    expect(refs(await list(a, `page_ids=${p1}&ignore=visible&sort=most_comments`))).toEqual(['IG9', 'FB2']);
    expect((await db.query("SELECT 1 FROM audit_log WHERE action='PK_POST_UPDATE'")).length).toBe(3);
    await a.request('/', send('PATCH', { page_id: p1, ref: 'FB1', hidden_comments: 'none' }));
    expect((await list(a, `page_ids=${p1}&q=FB1`)).items[0]).toMatchObject({ ignored: true, hidden_comments: 'none' });
  });

  it('hộp bình luận: danh sách theo bài, tìm, lọc có SĐT, SĐT nhận ra, phân trang', async () => {
    const a = asUser('agent', ['SP·AAA']);
    const res = await a.request(`/comments?page_id=${p1}&ref=FB1`);
    const body = (await res.json()) as { items: { text: string; phones: string[]; conversation_id: number; customer_name: string }[]; total: number };
    expect(body.total).toBe(4);
    expect(body.items.map((i) => i.text)).toEqual(['ok', 'ib mình +84 987-654-321', 'Gọi em 0912 345 678 nhé', 'Giá bao nhiêu?']); // mới nhất lên đầu
    expect(body.items[1]).toMatchObject({ phones: ['0987654321'], customer_name: 'Khách B' });
    const phoneOnly = (await (await a.request(`/comments?page_id=${p1}&ref=FB1&phone=1`)).json()) as { total: number };
    expect(phoneOnly.total).toBe(2);
    const found = (await (await a.request(`/comments?page_id=${p1}&ref=FB1&q=${encodeURIComponent('Giá')}`)).json()) as { total: number };
    expect(found.total).toBe(1);
    const page2 = (await (await a.request(`/comments?page_id=${p1}&ref=FB1&limit=3&offset=3`)).json()) as { items: unknown[]; total: number };
    expect(page2).toMatchObject({ total: 4 });
    expect(page2.items).toHaveLength(1);
  });

  it('CSV số điện thoại: chỉ Quản trị; mỗi số một dòng (bình luận sớm nhất); đúng cột', async () => {
    const admin = asUser('admin');
    const res = await admin.request(`/export?page_id=${p1}&ref=IG9&kind=phones`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/csv');
    expect(res.headers.get('Content-Disposition')).toContain('so-dien-thoai-IG9.csv');
    const bytes = new Uint8Array(await res.clone().arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]); // BOM để Excel đọc đúng tiếng Việt
    const text = await res.text();
    expect(text.startsWith('Số điện thoại,Tên khách hàng,Thời gian bình luận,Nội dung bình luận\r\n')).toBe(true);
    const lines = text.trim().split('\r\n');
    expect(lines).toHaveLength(2); // tiêu đề + một số duy nhất 0399999999
    expect(lines[1]).toMatch(/^0399999999,Khách D,\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2},0399999999$/);
    for (const role of ['agent', 'lead', 'manager'] as const) {
      expect((await asUser(role, ['SP·AAA']).request(`/export?page_id=${p1}&ref=IG9&kind=phones`)).status).toBe(403);
    }
    expect((await db.query("SELECT 1 FROM audit_log WHERE action='PK_POST_EXPORT'")).length).toBe(1);
  });

  it('CSV bình luận: từ Trưởng nhóm CS, cũ nhất lên đầu, đúng cột', async () => {
    expect((await asUser('agent', ['SP·AAA']).request(`/export?page_id=${p1}&ref=FB1&kind=comments`)).status).toBe(403);
    const res = await asUser('lead', ['SP·AAA']).request(`/export?page_id=${p1}&ref=FB1&kind=comments`);
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split('\r\n');
    expect(lines[0]).toBe('Thời gian,Tên khách hàng,Số điện thoại,Nội dung bình luận,Mã hội thoại');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toMatch(/,Khách A,,Giá bao nhiêu\?,\d+$/);
    expect(lines[2]).toContain('0912345678');
    expect(lines[3]).toContain('0987654321');
  });

  it('người ngoài gian: 404 ở danh sách, bình luận, tải file, sửa; không lộ gian khác', async () => {
    const a = asUser('lead', ['TT·BBB']);
    expect((await a.request(`/?page_ids=${p1}`)).status).toBe(404);
    expect((await a.request(`/?page_ids=${p2},${p1}`)).status).toBe(404);
    expect((await a.request(`/comments?page_id=${p1}&ref=FB1`)).status).toBe(404);
    expect((await a.request(`/export?page_id=${p1}&ref=FB1&kind=comments`)).status).toBe(404);
    expect((await a.request('/', send('PATCH', { page_id: p1, ref: 'FB1', ignored: true }))).status).toBe(404);
    expect(await db.one('SELECT 1 FROM post_prefs')).toBeNull();
    expect((await list(a, `page_ids=${p2}`)).total).toBe(1);
  });

  it('không đủ vai: Chăm sóc khách xem được nhưng sửa là 403; cờ quyền trả đúng theo vai', async () => {
    const agent = asUser('agent', ['SP·AAA']);
    const r = await list(agent, `page_ids=${p1}`);
    expect(r.items[0]).toMatchObject({ can_write: false, can_export_comments: false, can_export_phones: false });
    expect((await agent.request('/', send('PATCH', { page_id: p1, ref: 'FB1', ignored: true }))).status).toBe(403);
    expect((await list(asUser('lead', ['SP·AAA']), `page_ids=${p1}`)).items[0]).toMatchObject({ can_write: true, can_export_comments: true, can_export_phones: false });
    expect((await list(asUser('admin'), `page_ids=${p1}`)).items[0]).toMatchObject({ can_write: true, can_export_comments: true, can_export_phones: true });
  });

  it('sửa bài không tồn tại thì 404; xoá gian xoá luôn cờ bài', async () => {
    const a = asUser('admin');
    expect((await a.request('/', send('PATCH', { page_id: p1, ref: 'KHONGCO', ignored: true }))).status).toBe(404);
    await a.request('/', send('PATCH', { page_id: p2, ref: 'V1', ignored: true }));
    expect(await db.one('SELECT 1 FROM post_prefs')).not.toBeNull();
    await db.query('DELETE FROM pages WHERE id=$1', [p2]);
    expect(await db.one('SELECT 1 FROM post_prefs')).toBeNull();
  });

  it('phân trang trả tổng đúng', async () => {
    const a = asUser('admin');
    const r = await list(a, `page_ids=${p1}&limit=2&offset=2&sort=most_comments`);
    expect(r.total).toBe(3);
    expect(refs(r)).toEqual(['FB2']);
  });
});
