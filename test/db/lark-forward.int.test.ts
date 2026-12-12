// Chuyển tin WhatsApp về Lark trên Postgres thật (bản tạm tự dựng): cài đặt có nhật ký và quyền, liên kết tin Lark ↔ hội thoại,
// chống trùng sự kiện, chọn hội thoại đích, gửi WhatsApp qua đường có sẵn (bên gửi giả), dọn bản ghi quá 30 ngày. Chạy: npm run test:db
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
let nextResult: ReplyResult = { ok: true, messageId: 'wamid.out1' };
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
type Reply = typeof import('../../src/inbox/lark-forward/reply.js');
let dir = '';
let db: Db;
let reply: Reply;
let settings: typeof import('../../src/server/api/pk/settings.js').pkSettingsRoutes;
let n = 0;
const OPEN_ID = 'ou_recipient1';

async function mkUser(role = 'admin'): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role) VALUES ($1,$2,$3) RETURNING id', [`nv-${++n}`, 'Người dùng', role]))!.id;
}
async function mkPage(platform: string, forward: Record<string, unknown> | null): Promise<number> {
  const id = (await db.one<{ id: number }>(
    "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,'Gian thử',$2,'meta',$3,$4,true) RETURNING id",
    [`pg-${++n}`, platform, `acc-${n}`, `WA·T${n}`],
  ))!.id;
  if (forward) await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'lark_forward',$2::jsonb)", [id, JSON.stringify(forward)]);
  return id;
}
const ON = { enabled: true, recipient_open_id: OPEN_ID, default_lang: 'en' };
async function mkConv(pageId: number, wa: string, hoursAgo: number, name = 'Khách'): Promise<number> {
  return (await db.one<{ id: number }>(
    `INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at)
     VALUES ($1,$2,'inbox',$3,'bot', now() - make_interval(hours => $4), now() - make_interval(hours => $4)) RETURNING id`,
    [pageId, `m:${wa}`, name, hoursAgo],
  ))!.id;
}
function api(id: number, role: AuthUser['role']) {
  const user: AuthUser = { id, username: 'u', display_name: 'u', role, scopes: role === 'admin' ? [] : [{ role, all: true, codes: [] }] };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/s', settings);
  return async (method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> => { // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
}

describe.skipIf(!bin)('chuyển tin WhatsApp về Lark trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pglark-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('065_lark_forward.sql');
    reply = await import('../../src/inbox/lark-forward/reply.js');
    settings = (await import('../../src/server/api/pk/settings.js')).pkSettingsRoutes;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, page_settings, lark_forward_links, lark_event_seen RESTART IDENTITY CASCADE');
    sent.length = 0;
    nextResult = { ok: true, messageId: 'wamid.out1' };
    n = 0;
  });

  it('cài đặt: mặc định tắt; Quản trị bật được và có nhật ký; thiếu người nhận hoặc sai gian thì 400; Trưởng nhóm 403', async () => {
    const admin = await mkUser('admin');
    const wa = await mkPage('whatsapp', null);
    const fb = await mkPage('facebook', null);
    const call = api(admin, 'admin');
    expect((await call('GET', `/s/${wa}`)).json.values.lark_forward).toEqual({ enabled: false, recipient_open_id: '', default_lang: 'en', translate_quality: 'fast', tone: '' });
    expect((await call('PUT', `/s/${wa}/values`, { values: { lark_forward: { enabled: true, recipient_open_id: '', default_lang: 'en' } } })).status).toBe(400);
    expect((await call('PUT', `/s/${fb}/values`, { values: { lark_forward: ON } })).status).toBe(400);
    const ok = await call('PUT', `/s/${wa}/values`, { values: { lark_forward: ON } });
    expect(ok.status).toBe(200);
    expect(ok.json.changed).toEqual(['lark_forward']);
    const log = await db.query<{ action: string; entity: string; before: any; after: any }>("SELECT action, entity, before, after FROM audit_log WHERE entity_id=$1", [String(wa)]); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'PK_SETTING_UPDATE', entity: 'pk_setting:general', before: { lark_forward: { enabled: false } }, after: { lark_forward: { enabled: true, recipient_open_id: OPEN_ID } } });
    const lead = await mkUser('agent');
    expect((await api(lead, 'lead')('PUT', `/s/${wa}/values`, { values: { lark_forward: ON } })).status).toBe(403);
  });

  it('chỉ gian WhatsApp đang bật và đúng người nhận mới tính', async () => {
    const a = await mkPage('whatsapp', ON);
    await mkPage('whatsapp', { ...ON, enabled: false });
    await mkPage('whatsapp', { ...ON, recipient_open_id: 'ou_nguoikhac1' });
    await mkPage('whatsapp', null);
    await mkPage('facebook', ON);
    expect(await reply.defaultReplyDeps.enabledPages(OPEN_ID)).toEqual([{ id: a, name: 'Gian thử', defaultLang: 'en', translateQuality: 'fast', tone: '' }]);
    expect(await reply.defaultReplyDeps.enabledPages('ou_nguoila1')).toEqual([]);
  });

  it('chống trùng: mã sự kiện hoặc mã tin đã thấy thì từ chối', async () => {
    const d = reply.defaultReplyDeps;
    expect(await d.claim(['m:om_1', 'e:ev_1'])).toBe(true);
    expect(await d.claim(['m:om_1', 'e:ev_2'])).toBe(false);
    expect(await d.claim(['m:om_2', 'e:ev_1'])).toBe(false);
    expect(await d.claim(['m:om_3', 'e:ev_3'])).toBe(true);
  });

  it('liên kết: reply tìm ra đúng hội thoại, ưu tiên tin được reply trực tiếp; xoá hội thoại thì liên kết đi theo', async () => {
    const p = await mkPage('whatsapp', ON);
    const c1 = await mkConv(p, '84900000001', 1);
    const c2 = await mkConv(p, '84900000002', 1);
    const { defaultForwardDeps } = await import('../../src/inbox/lark-forward/forward.js');
    await defaultForwardDeps.saveLink('om_a', c1);
    await defaultForwardDeps.saveLink('om_b', c2);
    await defaultForwardDeps.saveLink('om_b', c1); // gửi trùng id: giữ bản đầu
    const d = reply.defaultReplyDeps;
    expect(await d.linkedConversation(['om_b', 'om_a'])).toBe(c2);
    expect(await d.linkedConversation(['om_zzz'])).toBeNull();
    await db.query('DELETE FROM conversations WHERE id=$1', [c1]);
    expect(await d.linkedConversation(['om_a'])).toBeNull();
  });

  it('không reply: hội thoại có tin khách gần nhất, chỉ trong các gian của người nhận', async () => {
    const mine = await mkPage('whatsapp', ON);
    const other = await mkPage('whatsapp', null);
    await mkConv(mine, '84900000001', 5, 'Cũ');
    const recent = await mkConv(mine, '84900000002', 1, 'Mới');
    await mkConv(other, '84900000003', 0, 'Gian khác');
    const got = await reply.defaultReplyDeps.latestConversation([mine]);
    expect(got).toMatchObject({ id: recent, customer_name: 'Mới', account: 'acc-1', platform: 'whatsapp' });
    expect(await reply.defaultReplyDeps.latestConversation([])).toBeNull();
  });

  it('chạy trọn đường: reply → dịch (giả) → gửi WhatsApp qua đường có sẵn → ghi tin, bot nhường, báo lại trong Lark', async () => {
    const p = await mkPage('whatsapp', ON);
    const c = await mkConv(p, '84900000001', 2, 'John');
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','How much?', now())", [c]);
    const { defaultForwardDeps } = await import('../../src/inbox/lark-forward/forward.js');
    await defaultForwardDeps.saveLink('om_fwd', c);
    const told: string[] = [];
    const deps = { ...reply.defaultReplyDeps, translate: vi.fn(async () => ({ lang: 'en', text: 'It is 500k' })), tell: async (_o: string, t: string) => void told.push(t) };
    const m = { eventId: 'ev-1', messageId: 'om_in_1', openId: OPEN_ID, chatType: 'p2p', messageType: 'text', text: 'Giá 500k ạ', parentId: 'om_fwd', rootId: '' };
    expect(await reply.handleLarkMessage(m, deps)).toBe('sent');
    expect(deps.translate).toHaveBeenCalledWith('Giá 500k ạ', ['How much?'], 'en', expect.any(Object));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'meta', platform: 'whatsapp', account: 'acc-1', conversationExternalId: 'm:84900000001', text: 'It is 500k', idempotencyKey: 'lark:om_in_1', sentBy: 'staff' });
    const rows = await db.query<{ text: string; sender: string; send_status: string; external_id: string }>("SELECT text, sender, send_status, external_id FROM messages WHERE conversation_id=$1 AND sender='staff'", [c]);
    expect(rows).toEqual([{ text: 'It is 500k', sender: 'staff', send_status: 'sent', external_id: 'wamid.out1' }]);
    expect((await db.one<{ status: string }>('SELECT status FROM conversations WHERE id=$1', [c]))!.status).toBe('staff');
    expect(told).toEqual(['Đã gửi cho John: It is 500k']);
    // Lark gửi lại đúng sự kiện đó: không gửi lần hai
    expect(await reply.handleLarkMessage(m, deps)).toBe('duplicate');
    expect(sent).toHaveLength(1);
  });

  it('gửi WhatsApp lỗi: tin đánh dấu failed, báo lý do, không báo đã gửi', async () => {
    const p = await mkPage('whatsapp', ON);
    const c = await mkConv(p, '84900000001', 2, 'John');
    nextResult = { ok: false, error: 'meta_rate_limit', retryable: true, unknownOutcome: false };
    const told: string[] = [];
    const deps = { ...reply.defaultReplyDeps, translate: vi.fn(async () => ({ lang: 'en', text: 'Hello' })), tell: async (_o: string, t: string) => void told.push(t) };
    const out = await reply.handleLarkMessage({ eventId: 'ev-9', messageId: 'om_in_9', openId: OPEN_ID, chatType: 'p2p', messageType: 'text', text: 'Xin chào', parentId: '', rootId: '' }, deps);
    expect(out).toBe('refused');
    expect((await db.one<{ send_status: string }>("SELECT send_status FROM messages WHERE conversation_id=$1", [c]))!.send_status).toBe('failed');
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('Chưa gửi cho John');
    expect(told[0]).not.toContain('Đã gửi');
  });

  it('ngoài 24 giờ: không gọi bên gửi', async () => {
    const p = await mkPage('whatsapp', ON);
    await mkConv(p, '84900000001', 30, 'John');
    const told: string[] = [];
    const deps = { ...reply.defaultReplyDeps, tell: async (_o: string, t: string) => void told.push(t) };
    expect(await reply.handleLarkMessage({ eventId: 'ev-8', messageId: 'om_in_8', openId: OPEN_ID, chatType: 'p2p', messageType: 'text', text: 'Xin chào', parentId: '', rootId: '' }, deps)).toBe('refused');
    expect(sent).toHaveLength(0);
    expect(told[0]).toContain('quá 24 giờ');
  });

  it('dọn: liên kết và mã sự kiện quá 30 ngày bị xoá, bản mới giữ', async () => {
    const p = await mkPage('whatsapp', ON);
    const c = await mkConv(p, '84900000001', 1);
    await db.query("INSERT INTO lark_forward_links (lark_message_id, conversation_id, created_at) VALUES ('om_old',$1, now() - interval '31 days'), ('om_new',$1, now())", [c]);
    await db.query("INSERT INTO lark_event_seen (dedupe_key, created_at) VALUES ('e:old', now() - interval '31 days'), ('e:new', now())");
    const { runRetention } = await import('../../src/worker/retention.js');
    const r = await runRetention();
    expect(r).toMatchObject({ larkForwardLinks: 1, larkEventSeen: 1 });
    expect((await db.query<{ lark_message_id: string }>('SELECT lark_message_id FROM lark_forward_links')).map((x) => x.lark_message_id)).toEqual(['om_new']);
    expect((await db.query<{ dedupe_key: string }>('SELECT dedupe_key FROM lark_event_seen')).map((x) => x.dedupe_key)).toEqual(['e:new']);
  });
});
