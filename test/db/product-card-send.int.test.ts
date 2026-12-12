// Gửi thẻ sản phẩm từ tab Sản phẩm trên Postgres thật (bản tạm tự dựng): đi đúng đường trả lời của ô soạn (phạm vi gian, người đang giữ,
// khoá chống trùng, nhật ký, không ký chữ), tin gửi đi mang loại thẻ để khung chat vẽ thẻ, tin dội về (item, PRODUCT_CARD) không ra hai bong bóng.
// Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyResult } from '../../src/channels/bridge/client.js';
import type { SendRequest } from '../../src/inbox/send.js';
import type { InboundMessage } from '../../src/inbox/types.js';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';

const sent: SendRequest[] = [];
let nextResult: ReplyResult = { ok: true, messageId: 'm_out_1' };
vi.mock('../../src/inbox/send.js', async (orig) => ({
  ...(await orig<typeof import('../../src/inbox/send.js')>()),
  sendToChannel: vi.fn(async (r: SendRequest): Promise<ReplyResult> => {
    sent.push(r);
    return nextResult;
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
let db: Db;
let routes: typeof import('../../src/server/api/inbox.js').inboxRoutes;
let repo: typeof import('../../src/inbox/repo.js').inboxRepo;
let n = 0;
const PID = '56765297350';

async function mkUser(name: string): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`${name}-${++n}`, name, 'agent']))!.id;
}
async function mkPage(code: string, channel: string, platform: string): Promise<{ id: number; account: string }> {
  const r = await db.one<{ id: number; external_id: string }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id, external_id',
    [`pg-${++n}`, `Gian ${code}`, platform, channel, `acc-${n}`, code],
  );
  return { id: r!.id, account: r!.external_id };
}
async function mkConv(pageId: number, extId: string): Promise<number> {
  return (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Khách','bot', now(), now()) RETURNING id",
    [pageId, extId],
  ))!.id;
}
function appFor(id: number, codes: string[] | 'all'): Hono<AppEnv> {
  const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'agent', scopes: [{ role: 'agent', all: codes === 'all', codes: codes === 'all' ? [] : codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/inbox', routes);
  return app;
}
const reply = (app: Hono<AppEnv>, conv: number, body: Record<string, unknown>) =>
  app.request(`/inbox/conversations/${conv}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const msgs = (conv: number) =>
  db.query<{ id: number; sender: string; text: string; send_status: string; send_error: string | null; external_id: string | null; kind: string | null; product_id: string | null }>(
    "SELECT id, sender, text, send_status, send_error, external_id, meta->>'message_type' AS kind, meta->>'product_id' AS product_id FROM messages WHERE conversation_id=$1 ORDER BY id",
    [conv],
  );
const echo = (account: string, convExt: string, messageId: string, meta: Record<string, unknown>): InboundMessage => ({
  channel: 'shopee', account, platform: 'shopee', source: 'inbox', conversationId: convExt, messageId, sender: 'bot',
  text: '', attachments: [], customerId: null, customerName: null, at: new Date().toISOString(), meta, dedupeKey: `bridge:shopee:${account}:${messageId}`,
} as InboundMessage);

describe.skipIf(!bin)('gửi thẻ sản phẩm trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgcard-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    await migrate();
    routes = (await import('../../src/server/api/inbox.js')).inboxRoutes;
    repo = (await import('../../src/inbox/repo.js')).inboxRepo;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, page_settings RESTART IDENTITY CASCADE');
    sent.length = 0;
    nextResult = { ok: true, messageId: 'm_out_1' };
    n = 0;
  });

  it('Shopee: gửi thẻ qua đường trả lời, text rỗng không ký, tin gửi đi là thẻ item, nhận hội thoại, nhật ký có mã sản phẩm', async () => {
    const u = await mkUser('an');
    const p = await mkPage('SP·GVN', 'shopee', 'shopee');
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'signature','{\"enabled\":true,\"text\":\"— Gymplaza\",\"newline\":false}')", [p.id]);
    const c = await mkConv(p.id, 'conv-1');
    const r = await reply(appFor(u, 'all'), c, { product_id: PID, client_key: 'key-card-0001' });
    expect(r.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'shopee', text: '', productId: PID, sentBy: 'staff', idempotencyKey: 'staff:key-card-0001' });
    expect(await msgs(c)).toMatchObject([{ sender: 'staff', text: '', send_status: 'sent', external_id: 'm_out_1', kind: 'item', product_id: PID }]);
    const conv = await db.one<{ status: string; assignee_user_id: number; last_preview: string }>('SELECT status, assignee_user_id, last_preview FROM conversations WHERE id=$1', [c]);
    expect(conv).toMatchObject({ status: 'staff', assignee_user_id: u, last_preview: 'Đã gửi thẻ sản phẩm' });
    const a = await db.one<{ action: string; after: Record<string, unknown> }>("SELECT action, after FROM audit_log WHERE entity='conversation' AND entity_id=$1", [String(c)]);
    expect(a).toMatchObject({ action: 'INBOX_REPLY', after: { ok: true, product_id: PID } });
    // Cùng khoá gửi lại: không ra hai thẻ
    expect((await reply(appFor(u, 'all'), c, { product_id: PID, client_key: 'key-card-0001' })).status).toBe(409);
    expect(sent).toHaveLength(1);
  });

  it('TikTok Seller gửi được; mã sai, kèm chữ, duyệt nháp hay gian Facebook, Zalo, bình luận TikTok bị từ chối trước khi ghi gì', async () => {
    const u = await mkUser('an');
    const app = appFor(u, 'all');
    const tts = await mkConv((await mkPage('TTS·GVN', 'tiktok', 'tiktok_shop')).id, 'tconv-1');
    expect((await reply(app, tts, { product_id: '1729' })).status).toBe(200);
    expect(sent[0]).toMatchObject({ channel: 'tiktok', platform: 'tiktok_shop', productId: '1729', text: '' });
    const sp = await mkConv((await mkPage('SP·GVN', 'shopee', 'shopee')).id, 'conv-2');
    for (const body of [{ product_id: 'abc' }, { product_id: '1'.repeat(31) }, { product_id: '12 3' }, { product_id: 12 }, { product_id: PID, text: 'Dạ' }, { product_id: PID, approve_draft: true }, {}]) {
      expect((await reply(app, sp, body)).status).toBe(400);
    }
    for (const [code, channel, platform, ext] of [['FB·GVN', 'meta', 'facebook', 'm:psid-1'], ['ZL·GVN', 'zalo', 'zalo_oa', 'z1'], ['TT·GVN', 'tiktok', 'tiktok', 'cmt-1']] as const) {
      const c = await mkConv((await mkPage(code, channel, platform)).id, ext);
      const r = await reply(app, c, { product_id: PID });
      expect(r.status).toBe(400);
      expect(((await r.json()) as { error: string }).error).toBe('Chỉ gian Shopee, TikTok Seller gửi được thẻ sản phẩm');
      expect(await msgs(c)).toHaveLength(0);
    }
    expect(await msgs(sp)).toHaveLength(0);
    expect(sent).toHaveLength(1);
  });

  it('người ngoài gian 404; người khác đang giữ 409; không gửi gì', async () => {
    const u = await mkUser('an');
    const other = await mkUser('bao');
    const c = await mkConv((await mkPage('SP·GVN', 'shopee', 'shopee')).id, 'conv-1');
    expect((await reply(appFor(u, ['SP·KHAC']), c, { product_id: PID })).status).toBe(404);
    await db.query("UPDATE conversations SET status='staff', assignee_user_id=$2, assigned_at=now() WHERE id=$1", [c, other]);
    const held = await reply(appFor(u, 'all'), c, { product_id: PID });
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ code: 'held' });
    expect(sent).toHaveLength(0);
    expect(await msgs(c)).toHaveLength(0);
  });

  it('app nguồn cũ chưa nhận product_id (400): báo "chưa hỗ trợ gửi thẻ", tin đánh dấu lỗi, không cờ cần kiểm', async () => {
    const u = await mkUser('an');
    const c = await mkConv((await mkPage('SP·GVN', 'shopee', 'shopee')).id, 'conv-1');
    nextResult = { ok: false, error: 'http_400', retryable: false, unknownOutcome: false };
    const r = await reply(appFor(u, 'all'), c, { product_id: PID, client_key: 'key-card-0002' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'App nguồn chưa hỗ trợ gửi thẻ, dùng Chèn link', code: 'product_unsupported' });
    expect(await msgs(c)).toMatchObject([{ send_status: 'failed', send_error: 'product_card_not_supported', kind: 'item' }]);
    expect((await db.one<{ needs_check: boolean }>('SELECT needs_check FROM conversations WHERE id=$1', [c]))!.needs_check).toBe(false);
    // Lỗi khác (sàn chặn) vẫn báo như tin chữ
    nextResult = { ok: false, error: 'rate_limited', retryable: true, unknownOutcome: false };
    expect((await reply(appFor(u, 'all'), c, { product_id: PID })).status).toBe(502);
  });

  it('tin dội về của thẻ: cùng mã tin thì bỏ; không rõ kết quả thì ghép theo mã sản phẩm (PRODUCT_CARD), không ra bong bóng thứ hai', async () => {
    const u = await mkUser('an');
    const p = await mkPage('SP·GVN', 'shopee', 'shopee');
    const c = await mkConv(p.id, 'conv-1');
    expect((await reply(appFor(u, 'all'), c, { product_id: PID })).status).toBe(200);
    expect((await repo.ingest(p.id, echo(p.account, 'conv-1', 'm_out_1', { message_type: 'item', product_id: PID }))).inserted).toBe(false);
    expect(await msgs(c)).toHaveLength(1);

    nextResult = { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
    expect((await reply(appFor(u, 'all'), c, { product_id: '1729' })).status).toBe(409);
    // Thẻ của sản phẩm khác không bị ghép nhầm
    expect((await repo.ingest(p.id, echo(p.account, 'conv-1', 'tt-other', { message_type: 'PRODUCT_CARD', product_id: '999' }))).inserted).toBe(true);
    expect((await repo.ingest(p.id, echo(p.account, 'conv-1', 'tt-9', { message_type: 'PRODUCT_CARD', product_id: 1729 }))).inserted).toBe(false);
    const rows = await msgs(c);
    expect(rows).toHaveLength(3);
    expect(rows.find((m) => m.external_id === 'tt-9')).toMatchObject({ sender: 'staff', send_status: 'sent', kind: 'item', product_id: '1729' });
    // Thẻ dội về không có dòng gửi đi (gửi từ Seller Centre) vẫn giữ loại thẻ để khung chat vẽ thẻ
    expect(rows.find((m) => m.external_id === 'tt-other')).toMatchObject({ sender: 'bot', kind: 'PRODUCT_CARD', product_id: '999' });
  });

  it('tự sửa câu chữ: gian bật thì tin nhân viên gõ được sửa rồi mới ký và gửi; gian không bật thì gửi nguyên văn', async () => {
    await db.query("DELETE FROM settings WHERE key='text_fix_words'");
    const u = await mkUser('an');
    const on = await mkPage('SP·GVN', 'shopee', 'shopee');
    const off = await mkPage('SP·XYZ', 'shopee', 'shopee');
    await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'text_fix','true'), ($1,'signature','{\"enabled\":true,\"text\":\"— Gymplaza\",\"newline\":false}'), ($2,'text_fix','false')", [on.id, off.id]);
    const app = appFor(u, 'all');
    const a = await mkConv(on.id, 'conv-fix-1');
    const ra = await reply(app, a, { text: 'dạ bên em ko còn sp này ạ. anh xem vị khác nhé', client_key: 'key-fix-00001' });
    expect(ra.status).toBe(200);
    // Phản hồi trả đúng chữ đã gửi để giao diện gỡ bong bóng tạm (chữ gõ khác chữ gửi)
    expect(await ra.json()).toEqual({ ok: true, text: 'Dạ bên em không còn sản phẩm này ạ. Anh xem vị khác nhé. — Gymplaza' });
    expect(sent[0]).toMatchObject({ text: 'Dạ bên em không còn sản phẩm này ạ. Anh xem vị khác nhé. — Gymplaza', sentBy: 'staff' });
    expect((await msgs(a))[0]).toMatchObject({ sender: 'staff', text: 'Dạ bên em không còn sản phẩm này ạ. Anh xem vị khác nhé. — Gymplaza' });
    const b = await mkConv(off.id, 'conv-fix-2');
    expect((await reply(app, b, { text: 'dạ bên em ko còn sp này ạ', client_key: 'key-fix-00002' })).status).toBe(200);
    expect(sent[1]).toMatchObject({ text: 'dạ bên em ko còn sp này ạ' });
  });
});
