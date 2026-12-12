// Gửi ảnh, tệp trong ô soạn trên Postgres thật (bản tạm tự dựng): nhận multipart, kiểm theo nội dung, lưu đĩa, ghi tin kèm attachments,
// kiểm quyền theo gian khi tải lại, địa chỉ ký cho app sàn, nhật ký không có tên hay nội dung tệp. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyResult } from '../../src/channels/bridge/client.js';
import type { SendRequest } from '../../src/inbox/send.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';

const sent: SendRequest[] = [];
let nextResult: ReplyResult = { ok: true, messageId: 'm_out_1' };
let gate: Promise<void> | null = null;
vi.mock('../../src/inbox/send.js', async (orig) => ({
  ...(await orig<typeof import('../../src/inbox/send.js')>()),
  sendToChannel: vi.fn(async (r: SendRequest): Promise<ReplyResult> => {
    sent.push(r);
    if (gate) await gate;
    // Mỗi lần gửi mặc định một mã tin riêng (Meta không trả trùng mã)
    return nextResult.ok && nextResult.messageId === 'm_out_1' ? { ...nextResult, messageId: `m_out_${sent.length}` } : nextResult;
  }),
}));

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
let uploads = '';
let db: Db;
let routes: typeof import('../../src/server/api/inbox.js').inboxRoutes;
let signed: typeof import('../../src/server/api/outgoing-files.js').signedFileRoutes;
let signedUrl: typeof import('../../src/inbox/attachments.js').signedFileUrl;
let n = 0;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const PDF = Buffer.from('%PDF-1.7\nnoi dung bao gia\n', 'latin1');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 1)]);

async function mkUser(name: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, 'agent']))!.id;
}
async function mkPage(code: string, channel: string, platform: string): Promise<number> {
  return (await db.one<{ id: number }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
    [`pg-${++n}`, `Gian ${code}`, platform, channel, `acc-${n}`, code],
  ))!.id;
}
async function mkConv(pageId: number, extId: string): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Khách','staff', now(), now()) RETURNING id",
    [pageId, extId],
  ))!.id;
}
function appFor(id: number, codes: string[] | 'all'): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'lead', scopes: [{ role: 'lead', all: codes === 'all', codes: codes === 'all' ? [] : codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/inbox', routes);
  return app;
}
function form(parts: { text?: string; key?: string; files?: { name: string; data: Buffer }[] }): FormData {
  const f = new FormData();
  if (parts.text !== undefined) f.set('text', parts.text);
  if (parts.key) f.set('client_key', parts.key);
  for (const x of parts.files ?? []) f.append('files', new File([new Uint8Array(x.data)], x.name));
  return f;
}
const post = (app: Hono<AppEnv>, conv: number, body: FormData) => app.request(`/inbox/conversations/${conv}/reply-files`, { method: 'POST', body });
const msgs = (conv: number) => db.query<{ id: number; text: string; attachments: { type: string; file_id: string; name: string }[] | null; send_status: string }>('SELECT id, text, attachments, send_status FROM messages WHERE conversation_id=$1 ORDER BY id', [conv]);

describe.skipIf(!bin)('gửi ảnh, tệp trong ô soạn trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgup-'));
    uploads = path.join(dir, 'uploads');
    process.env.UPLOAD_DIR = uploads;
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('016_outgoing_attachments.sql');
    routes = (await import('../../src/server/api/inbox.js')).inboxRoutes;
    const files = await import('../../src/server/api/outgoing-files.js');
    signed = files.signedFileRoutes;
    signedUrl = (await import('../../src/inbox/attachments.js')).signedFileUrl;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, outgoing_attachments, page_settings RESTART IDENTITY CASCADE');
    sent.length = 0;
    nextResult = { ok: true, messageId: 'm_out_1' };
    gate = null;
    delete process.env.BRIDGE_ATTACHMENTS;
    n = 0;
  });

  it('ảnh kèm chữ qua Facebook: ghi tin có attachments, lưu đĩa, chuyển tệp cho lớp gửi, nhật ký không có tên tệp', async () => {
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    const r = await post(appFor(u, 'all'), c, form({ text: 'Ảnh sản phẩm ạ', key: 'key-up-0001', files: [{ name: 'khach-hang-nguyen-van-a.png', data: PNG }] }));
    expect(r.status).toBe(200);
    const [m] = await msgs(c);
    expect(m).toMatchObject({ text: 'Ảnh sản phẩm ạ', send_status: 'sent' });
    expect(m!.attachments).toHaveLength(1);
    expect(m!.attachments![0]).toMatchObject({ type: 'image', name: 'khach-hang-nguyen-van-a.png', mime: 'image/png', size: PNG.length });
    expect(sent[0]!.attachments).toHaveLength(1);
    expect(sent[0]!.text).toBe('Ảnh sản phẩm ạ');
    const row = await db.one<{ storage_path: string; sha256: string; position: number }>('SELECT storage_path, sha256, position FROM outgoing_attachments');
    expect(row).toMatchObject({ position: 0 });
    expect(existsSync(path.join(uploads, row!.storage_path))).toBe(true);
    const log = await db.one<{ action: string; after: Record<string, unknown> }>('SELECT action, after FROM audit_log ORDER BY id DESC LIMIT 1');
    expect(log!.action).toBe('INBOX_REPLY');
    expect(log!.after).toMatchObject({ ok: true, files: [{ kind: 'image', mime: 'image/png', size: PNG.length }] });
    expect(JSON.stringify(log!.after)).not.toContain('nguyen-van-a');
    // Xem trước hội thoại hiện "Đã gửi ảnh" khi tin không có chữ
    const c2 = await mkConv(p, 'm:psid-2');
    expect((await post(appFor(u, 'all'), c2, form({ files: [{ name: 'a.png', data: PNG }, { name: 'bg.pdf', data: PDF }] }))).status).toBe(200);
    expect((await db.one<{ last_preview: string }>('SELECT last_preview FROM conversations WHERE id=$1', [c2]))!.last_preview).toBe('Đã gửi ảnh');
    const [only] = await msgs(c2);
    expect(only).toMatchObject({ text: '' });
    expect(only!.attachments!.map((a) => a.type)).toEqual(['image', 'file']);
  });

  it('chữ ký của gian chỉ thêm vào tin có chữ, tin chỉ có tệp thì không ký', async () => {
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'signature','{\"enabled\":true,\"text\":\"— Gymplaza\",\"newline\":false}')", [p]);
    const c = await mkConv(p, 'm:psid-1');
    await post(appFor(u, 'all'), c, form({ files: [{ name: 'bg.pdf', data: PDF }] }));
    await post(appFor(u, 'all'), c, form({ text: 'Dạ', files: [{ name: 'bg.pdf', data: PDF }] }));
    expect(sent.map((s) => s.text)).toEqual(['', 'Dạ — Gymplaza']);
  });

  it('kiểm theo nội dung: tệp chạy đổi đuôi pdf bị từ chối, hội thoại không bị nhận tay, không ghi tin, không để tệp trên đĩa', async () => {
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    const r = await post(appFor(u, 'all'), c, form({ text: 'x', files: [{ name: 'bao-gia.pdf', data: EXE }] }));
    expect(r.status).toBe(400);
    expect(await msgs(c)).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect((await db.one<{ assignee_user_id: number | null }>('SELECT assignee_user_id FROM conversations WHERE id=$1', [c]))!.assignee_user_id).toBeNull();
    expect((await post(appFor(u, 'all'), c, form({ text: 'x' }))).status).toBe(400); // không có tệp nào
  });

  it('kênh chưa nhận tệp (Shopee, Zalo, Instagram) báo rõ trước khi ghi gì; bật BRIDGE_ATTACHMENTS thì cho qua', async () => {
    const u = await mkUser('an');
    const shopee = await mkConv(await mkPage('SP·GVN', 'shopee', 'shopee'), 'cs-1');
    const insta = await mkConv(await mkPage('IG·GVN', 'meta', 'instagram'), 'm:ig-1');
    for (const c of [shopee, insta]) {
      const r = await post(appFor(u, 'all'), c, form({ text: 'x', files: [{ name: 'a.png', data: PNG }] }));
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe('Kênh này chưa nhận ảnh, tệp');
      expect(await msgs(c)).toHaveLength(0);
    }
    expect(sent).toHaveLength(0);
    process.env.BRIDGE_ATTACHMENTS = 'shopee';
    expect((await post(appFor(u, 'all'), shopee, form({ text: 'x', files: [{ name: 'a.png', data: PNG }] }))).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('gửi lỗi (quá khung 24 giờ): tin đánh dấu lỗi, trả 502, tệp vẫn xem lại được; chưa rõ kết quả thì cờ cần kiểm', async () => {
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    nextResult = { ok: false, error: 'meta_outside_window', retryable: false, unknownOutcome: false };
    const r = await post(appFor(u, 'all'), c, form({ text: 'x', files: [{ name: 'a.png', data: PNG }] }));
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain('24 giờ');
    expect((await msgs(c))[0]).toMatchObject({ send_status: 'failed' });
    nextResult = { ok: false, error: 'partial_sent', retryable: false, unknownOutcome: true };
    expect((await post(appFor(u, 'all'), c, form({ text: 'y', files: [{ name: 'a.png', data: PNG }] }))).status).toBe(409);
    expect((await db.one<{ needs_check: boolean }>('SELECT needs_check FROM conversations WHERE id=$1', [c]))!.needs_check).toBe(true);
    const log = await db.one<{ after: Record<string, unknown> }>('SELECT after FROM audit_log ORDER BY id DESC LIMIT 1');
    expect(log!.after).toMatchObject({ ok: false, error: 'partial_sent' });
  });

  it('cùng client_key gửi lại: 409, không ghi hai tin, không để tệp mồ côi trên đĩa', async () => {
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    const body = () => form({ text: 'x', key: 'key-dup-0001', files: [{ name: 'a.png', data: PNG }] });
    expect((await post(appFor(u, 'all'), c, body())).status).toBe(200);
    const before = readdirSync(path.join(uploads, 'outgoing'), { recursive: true }).length;
    expect((await post(appFor(u, 'all'), c, body())).status).toBe(409);
    expect(await msgs(c)).toHaveLength(1);
    expect(readdirSync(path.join(uploads, 'outgoing'), { recursive: true }).length).toBe(before);
  });

  it('người ngoài gian nhận 404 khi gửi và khi tải lại; người trong gian tải được, ảnh xem tại chỗ, tệp tải xuống', async () => {
    const u = await mkUser('an');
    const outsider = await mkUser('bao');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    expect((await post(appFor(outsider, ['SP·KHAC']), c, form({ text: 'x', files: [{ name: 'a.png', data: PNG }] }))).status).toBe(404);
    expect(sent).toHaveLength(0);
    await post(appFor(u, ['FB·GVN']), c, form({ files: [{ name: 'a.png', data: PNG }, { name: 'báo giá.pdf', data: PDF }] }));
    const [m] = await msgs(c);
    const [img, doc] = m!.attachments!;
    const get = (app: Hono<AppEnv>, id: string) => app.request(`/inbox/files/${id}`);
    expect((await get(appFor(outsider, ['SP·KHAC']), img!.file_id)).status).toBe(404);
    expect((await get(appFor(u, ['FB·GVN']), 'khong-phai-uuid')).status).toBe(404);
    const ri = await get(appFor(u, ['FB·GVN']), img!.file_id);
    expect(ri.status).toBe(200);
    expect(ri.headers.get('content-type')).toBe('image/png');
    expect(ri.headers.get('content-disposition')).toBe('inline');
    expect(Buffer.from(await ri.arrayBuffer())).toEqual(PNG);
    const rd = await get(appFor(u, ['FB·GVN']), doc!.file_id);
    expect(rd.headers.get('content-type')).toBe('application/pdf');
    expect(rd.headers.get('content-disposition')).toContain('attachment');
    expect(rd.headers.get('content-disposition')).toContain(encodeURIComponent('báo giá.pdf'));
    expect(rd.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('địa chỉ ký cho app sàn: đúng chữ ký thì tải được, sai hay hết hạn thì 404', async () => {
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    await post(appFor(u, 'all'), c, form({ files: [{ name: 'a.png', data: PNG }] }));
    const id = (await msgs(c))[0]!.attachments![0]!.file_id;
    const app = new Hono().route('/files', signed);
    const url = new URL(signedUrl(id));
    const ok = await app.request(`${url.pathname}${url.search}`);
    expect(ok.status).toBe(200);
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(PNG);
    expect((await app.request(`${url.pathname}?exp=${url.searchParams.get('exp')}&sig=${'0'.repeat(64)}`)).status).toBe(404);
    expect((await app.request(url.pathname)).status).toBe(404);
    const old = new URL(signedUrl(id, Date.now() - 3_600_000));
    expect((await app.request(`${old.pathname}${old.search}`)).status).toBe(404);
  });

  it('tin chữ thường vẫn đi đường cũ (không có tệp)', async () => {
    const u = await mkUser('an');
    const c = await mkConv(await mkPage('FB·GVN', 'meta', 'facebook'), 'm:psid-1');
    const r = await appFor(u, 'all').request(`/inbox/conversations/${c}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Dạ ok', client_key: 'key-txt-0001' }) });
    expect(r.status).toBe(200);
    expect(sent[0]).toMatchObject({ text: 'Dạ ok', attachments: [] });
    expect((await msgs(c))[0]!.attachments).toBeNull();
  });

  it('mỗi người một lần tải tệp lên cùng lúc: lần thứ hai 409 (giữ nguyên nội dung soạn), xong lần đầu thì gửi tiếp được', async () => {
    const u = await mkUser('an');
    const c = await mkConv(await mkPage('FB·GVN', 'meta', 'facebook'), 'm:psid-1');
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    const app = appFor(u, 'all');
    const first = post(app, c, form({ text: 'a', files: [{ name: 'a.png', data: PNG }] }));
    while (sent.length === 0) await new Promise((r) => setTimeout(r, 5));
    const second = await post(app, c, form({ text: 'b', files: [{ name: 'a.png', data: PNG }] }));
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: 'busy' });
    release();
    expect((await first).status).toBe(200);
    gate = null;
    expect((await post(app, c, form({ text: 'c', files: [{ name: 'a.png', data: PNG }] }))).status).toBe(200);
  });

  it('người ngoài gian hay người đang bị giữ chỗ bị chặn trước khi đọc thân (404, 409), kể cả khi thân là luồng không có Content-Length', async () => {
    const u = await mkUser('an');
    const other = await mkUser('bao');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    await db.query('UPDATE conversations SET assignee_user_id=$2, assigned_at=now() WHERE id=$1', [c, other]);
    let pulled = 0;
    const stream = (): ReadableStream<Uint8Array> => new ReadableStream({ pull(ctl) { pulled++; ctl.enqueue(new Uint8Array(1024)); if (pulled > 5000) ctl.close(); } });
    const raw = (app: Hono<AppEnv>) => app.request(`/inbox/conversations/${c}/reply-files`, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: stream(), duplex: 'half' } as RequestInit);
    expect((await raw(appFor(u, ['SP·KHAC']))).status).toBe(404);
    expect((await raw(appFor(u, 'all'))).status).toBe(409); // người khác đang giữ
    expect(pulled).toBeLessThan(50); // chưa đọc thân
  });

  it('thân quá 30 MB bị cắt: theo Content-Length thì 413 ngay; không có Content-Length thì cắt khi đọc luồng', async () => {
    const u = await mkUser('an');
    const c = await mkConv(await mkPage('FB·GVN', 'meta', 'facebook'), 'm:psid-1');
    const app = appFor(u, 'all');
    const url = `/inbox/conversations/${c}/reply-files`;
    const withLen = await app.request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(31 * 1024 * 1024) }, body: 'x' });
    expect(withLen.status).toBe(413);
    let sentBytes = 0;
    const big = new ReadableStream<Uint8Array>({ pull(ctl) { sentBytes += 1024 * 1024; ctl.enqueue(new Uint8Array(1024 * 1024)); if (sentBytes > 200 * 1024 * 1024) ctl.close(); } });
    const chunked = await app.request(url, { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: big, duplex: 'half' } as RequestInit);
    expect(chunked.status).toBe(413);
    expect(sentBytes).toBeLessThan(80 * 1024 * 1024);
    expect(await msgs(c)).toHaveLength(0);
  });

  it('gửi nhiều phần: lưu mọi mã tin Meta, tin dội về của từng phần bị bỏ qua, không ghép theo chữ trống', async () => {
    const { inboxRepo } = await import('../../src/inbox/repo.js');
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    const acc = (await db.one<{ external_id: string }>('SELECT external_id FROM pages WHERE id=$1', [p]))!.external_id;
    nextResult = { ok: true, messageId: 'm_1', extraIds: ['m_2', 'm_3'] };
    expect((await post(appFor(u, 'all'), c, form({ text: 'Báo giá', files: [{ name: 'a.png', data: PNG }, { name: 'b.pdf', data: PDF }] }))).status).toBe(200);
    expect(await db.query('SELECT external_id FROM outgoing_message_ids ORDER BY external_id')).toEqual([{ external_id: 'm_2' }, { external_id: 'm_3' }]);
    const echo = (messageId: string, text: string) => ({
      channel: 'meta', account: acc, platform: 'facebook' as const, source: 'inbox' as const, conversationId: 'm:psid-1', messageId, sender: 'staff' as const,
      text, attachments: [], customerId: null, customerName: null, at: new Date().toISOString(), meta: {}, dedupeKey: `meta:facebook:${messageId}`,
    });
    for (const id of ['m_1', 'm_2', 'm_3']) expect((await inboxRepo.ingest(p, echo(id, id === 'm_1' ? 'Báo giá' : ''))).inserted).toBe(false);
    expect(await msgs(c)).toHaveLength(1);
    // Tin chỉ có tệp (chữ trống) không bị ghép nhầm với một tin dội về lạ
    nextResult = { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
    await post(appFor(u, 'all'), c, form({ files: [{ name: 'a.png', data: PNG }] }));
    expect((await inboxRepo.ingest(p, echo('m_x', ''))).inserted).toBe(true);
  });

  it('dọn tệp mồ côi: tệp cũ của tin đã bị dọn theo hạn lưu hay gian đã xoá bị xoá, tệp còn dòng DB được giữ', async () => {
    const { runFileSweep } = await import('../../src/inbox/file-sweep.js');
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    const r1 = await post(appFor(u, 'all'), c, form({ files: [{ name: 'a.png', data: PNG }] }));
    const r2 = await post(appFor(u, 'all'), c, form({ text: 'hai', files: [{ name: 'b.pdf', data: PDF }] }));
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const rows = await db.query<{ id: string; storage_path: string; message_id: number }>('SELECT id, storage_path, message_id FROM outgoing_attachments ORDER BY position, created_at');
    expect(rows).toHaveLength(2);
    const { utimesSync } = await import('node:fs');
    const old = Date.now() / 1000 - 7200;
    for (const r of rows) utimesSync(path.join(uploads, r.storage_path), old, old);
    expect(await runFileSweep()).toBe(0);
    await db.query('DELETE FROM pages WHERE id=$1', [p]); // xoá gian: cascade bỏ hội thoại, tin, dòng tệp
    expect(await db.query('SELECT 1 FROM outgoing_attachments')).toHaveLength(0);
    expect(await runFileSweep()).toBe(2);
    for (const r of rows) expect(existsSync(path.join(uploads, r.storage_path))).toBe(false);
    // Tệp mới ghi (dưới 1 giờ) chưa bị đụng dù chưa có dòng DB
    const u2 = await mkUser('bao');
    const c2 = await mkConv(await mkPage('FB·KHAC', 'meta', 'facebook'), 'm:psid-2');
    await post(appFor(u2, 'all'), c2, form({ files: [{ name: 'a.png', data: PNG }] }));
    expect(await runFileSweep()).toBe(0);
  });

  it('tệp gửi đi ở kênh khác WhatsApp quá 30 ngày: xoá dòng và tệp trên đĩa, tin giữ lại với nhãn hết hạn; tệp dưới 30 ngày giữ nguyên; chạy lại không lỗi', async () => {
    const { runFileSweep } = await import('../../src/inbox/file-sweep.js');
    const { countExpiredOutgoing, expireOutgoingFiles } = await import('../../src/inbox/outgoing-file-expiry.js');
    const { utimesSync } = await import('node:fs');
    const u = await mkUser('an');
    const p = await mkPage('FB·GVN', 'meta', 'facebook');
    const c = await mkConv(p, 'm:psid-1');
    const r1 = await post(appFor(u, 'all'), c, form({ text: 'cũ', key: 'key-exp-0001', files: [{ name: 'a.png', data: PNG }, { name: 'bao-gia.pdf', data: PDF }] }));
    const r2 = await post(appFor(u, 'all'), c, form({ text: 'mới', key: 'key-exp-0002', files: [{ name: 'b.png', data: PNG }] }));
    expect([r1.status, r2.status]).toEqual([200, 200]);
    const rows = await db.query<{ id: string; storage_path: string; message_id: number; file_name: string }>('SELECT id, storage_path, message_id, file_name FROM outgoing_attachments ORDER BY message_id, position');
    expect(rows).toHaveLength(3);
    const oldMsg = rows[0]!.message_id;
    await db.query("UPDATE outgoing_attachments SET created_at = now() - interval '30 days 1 minute' WHERE message_id=$1", [oldMsg]);
    await db.query("UPDATE outgoing_attachments SET created_at = now() - interval '29 days 23 hours' WHERE message_id<>$1", [oldMsg]);
    const past = Date.now() / 1000 - 7200;
    for (const r of rows) utimesSync(path.join(uploads, r.storage_path), past, past);
    expect(await countExpiredOutgoing()).toBe(2);
    expect(await runFileSweep()).toBe(2); // hai tệp trên đĩa của tin cũ bị xoá
    expect(await countExpiredOutgoing()).toBe(0);
    const left = await db.query<{ id: string }>('SELECT id FROM outgoing_attachments');
    expect(left.map((r) => r.id)).toEqual([rows[2]!.id]);
    expect(existsSync(path.join(uploads, rows[0]!.storage_path))).toBe(false);
    expect(existsSync(path.join(uploads, rows[1]!.storage_path))).toBe(false);
    expect(existsSync(path.join(uploads, rows[2]!.storage_path))).toBe(true);
    const all = await msgs(c);
    expect(all).toHaveLength(2);
    expect(all[0]!.text).toBe('cũ');
    expect(all[0]!.attachments).toEqual([{ type: 'image', expired: true, name: 'a.png', keep_days: 30 }, { type: 'file', expired: true, name: 'bao-gia.pdf', keep_days: 30 }]);
    expect(all[1]!.attachments![0]).toMatchObject({ type: 'image', file_id: rows[2]!.id });
    // Chạy lại: không lỗi, không đổi thêm
    expect(await expireOutgoingFiles()).toEqual({ files: 0, messages: 0 });
    expect(await runFileSweep()).toBe(0);
    expect(JSON.stringify(await msgs(c))).toBe(JSON.stringify(all));
  });
});
