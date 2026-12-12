// Nhắn thẳng từ khung soạn botHub ở gian WhatsApp bật tự dịch (chỉ người nhận đã cài), bản dịch hiện ở khung chat, ảnh gửi qua WhatsApp quét mã
// chuyển sang ảnh của WhatsApp và xoá bản trên máy chủ, trên Postgres thật (bản tạm tự dựng). Chạy: npm run test:db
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
const translate = vi.fn();
vi.mock('../../src/lib/translate/translate.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/translate/translate.js')>()),
  translateOutbound: (...a: unknown[]) => translate(...a),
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
let dir = '';
let uploads = '';
let db: Db;
let inbox: typeof import('../../src/server/api/inbox.js').inboxRoutes;
let pkConv: typeof import('../../src/server/api/pk/conversation.js').pkConversationRoutes;
let n = 0;
const OPEN_ID = 'ou_recipient1';
const ON = { enabled: true, recipient_open_id: OPEN_ID, default_lang: 'en' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

async function mkUser(openId: string | null): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role, lark_open_id) VALUES ($1,$2,$3,$4) RETURNING id', [`u-${++n}`, 'Người dùng', 'admin', openId]))!.id;
}
async function mkPage(forward: Record<string, unknown> | null, platform = 'whatsapp_qr', channel = 'whatsapp_qr'): Promise<number> {
  const id = (await db.one<{ id: number }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
    [`pg-${++n}`, 'Gian thử', platform, channel, `wa_8490000000${n}`, `WA·T${n}`],
  ))!.id;
  if (forward) await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'lark_forward',$2::jsonb)", [id, JSON.stringify(forward)]);
  return id;
}
async function mkConv(pageId: number, wa = '84901234567'): Promise<number> {
  const id = (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Khách','staff', now(), now()) RETURNING id",
    [pageId, `m:${wa}`],
  ))!.id;
  await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'customer','How much is it?', '{\"vi_translation\":\"Cái này giá bao nhiêu?\"}'::jsonb, now())", [id]);
  return id;
}
function app(userId: number): Hono<AppEnv> {
  const user: AuthUser = { id: userId, username: 'u', display_name: 'u', role: 'admin', scopes: [] };
  const a = new Hono<AppEnv>();
  a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  a.use('*', async (c, next) => (c.set('user', user), next()));
  a.route('/inbox', inbox);
  a.route('/pk', pkConv);
  return a;
}
const reply = (a: Hono<AppEnv>, conv: number, text: string, key: string) =>
  a.request(`/inbox/conversations/${conv}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, client_key: key }) });
const staffMsgs = (conv: number) => db.query<{ text: string; meta: Record<string, unknown> | null; attachments: Record<string, unknown>[] | null }>("SELECT text, meta, attachments FROM messages WHERE conversation_id=$1 AND sender='staff' ORDER BY id", [conv]);

describe.skipIf(!bin)('dịch khi anh nhắn thẳng từ khung soạn botHub, trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgdirect-'));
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
    await migrate();
    inbox = (await import('../../src/server/api/inbox.js')).inboxRoutes;
    pkConv = (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes;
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
    nextResult = { ok: true, messageId: 'wamid.out1' };
    translate.mockReset();
    translate.mockResolvedValue({ lang: 'en', text: 'It is 500k.' });
    n = 0;
  });

  it('anh (người nhận đã cài) nhắn khách viết tiếng Anh: gửi bản tiếng Anh, tin lưu câu tiếng Anh kèm câu tiếng Việt gốc', async () => {
    const anh = await mkUser(OPEN_ID);
    const page = await mkPage(ON);
    const conv = await mkConv(page);
    const r = await reply(app(anh), conv, 'Dạ cái này 500k ạ', 'key-direct-0001');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { text: string }).text).toBe('It is 500k.');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toBe('It is 500k.');
    expect(translate).toHaveBeenCalledWith('Dạ cái này 500k ạ', ['How much is it?'], 'en', undefined, { quality: 'fast', tone: '' });
    const [m] = await staffMsgs(conv);
    expect(m).toMatchObject({ text: 'It is 500k.', meta: { original_vi: 'Dạ cái này 500k ạ' } });
  });

  it('khách không viết tiếng Anh: gửi nguyên văn, không có câu gốc riêng', async () => {
    const anh = await mkUser(OPEN_ID);
    const conv = await mkConv(await mkPage(ON));
    translate.mockResolvedValue({ lang: 'zh', text: '五百' });
    expect((await reply(app(anh), conv, 'Dạ 500k ạ', 'key-direct-0002')).status).toBe(200);
    expect(sent[0]!.text).toBe('Dạ 500k ạ');
    expect((await staffMsgs(conv))[0]!.meta).toBeNull();
  });

  it('nhân viên khác ở gian đó, hoặc anh ở gian không bật: gửi đúng chữ đã gõ, không gọi AI', async () => {
    const anh = await mkUser(OPEN_ID);
    const other = await mkUser('ou_nhanvien2');
    const noLink = await mkUser(null);
    const onPage = await mkPage(ON);
    const on = await mkConv(onPage);
    const on2 = await mkConv(onPage, '84907654321');
    const off = await mkConv(await mkPage(null));
    const offFlag = await mkConv(await mkPage({ ...ON, enabled: false }));
    const fb = await mkConv(await mkPage(ON, 'facebook', 'meta'));
    expect((await reply(app(other), on, 'Chào bạn ạ', 'key-direct-0003')).status).toBe(200);
    expect((await reply(app(noLink), on2, 'Chào bạn ạ 2', 'key-direct-0004')).status).toBe(200);
    expect((await reply(app(anh), off, 'Chào bạn ạ 3', 'key-direct-0005')).status).toBe(200);
    expect((await reply(app(anh), offFlag, 'Chào bạn ạ 4', 'key-direct-0006')).status).toBe(200);
    expect((await reply(app(anh), fb, 'Chào bạn ạ 5', 'key-direct-0007')).status).toBe(200);
    expect(sent.map((s) => s.text)).toEqual(['Chào bạn ạ', 'Chào bạn ạ 2', 'Chào bạn ạ 3', 'Chào bạn ạ 4', 'Chào bạn ạ 5']);
    expect(translate).not.toHaveBeenCalled();
  });

  it('dịch hỏng: không gửi, không ghi tin, báo mã translate_failed để khung soạn giữ chữ', async () => {
    const anh = await mkUser(OPEN_ID);
    const conv = await mkConv(await mkPage(ON));
    translate.mockRejectedValue(new Error('AI down'));
    const r = await reply(app(anh), conv, 'Dạ còn hàng ạ', 'key-direct-0008');
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: 'translate_failed' });
    expect(sent).toHaveLength(0);
    expect(await staffMsgs(conv)).toHaveLength(0);
    // Gửi lại cùng khoá sau khi AI chạy lại: gửi được, vì lần trước chưa ghi gì
    translate.mockResolvedValue({ lang: 'en', text: 'Yes, in stock' });
    expect((await reply(app(anh), conv, 'Dạ còn hàng ạ', 'key-direct-0008')).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('khung chat: bản dịch tin khách và câu gốc của tin đã dịch chỉ hiện khi gian còn bật chuyển tin', async () => {
    const anh = await mkUser(OPEN_ID);
    const page = await mkPage(ON);
    const conv = await mkConv(page);
    await reply(app(anh), conv, 'Dạ cái này 500k ạ', 'key-direct-0009');
    const a = app(anh);
    const read = async (): Promise<{ sender: string; vi_translation: string | null; original_vi: string | null }[]> =>
      ((await (await a.request(`/pk/conversations/${conv}`)).json()) as { messages: { sender: string; vi_translation: string | null; original_vi: string | null }[] }).messages;
    let msgs = await read();
    expect(msgs.find((m) => m.sender === 'customer')).toMatchObject({ vi_translation: 'Cái này giá bao nhiêu?', original_vi: null });
    expect(msgs.find((m) => m.sender === 'staff')).toMatchObject({ vi_translation: null, original_vi: 'Dạ cái này 500k ạ' });
    await db.query("UPDATE page_settings SET value = jsonb_set(value, '{enabled}', 'false') WHERE page_id=$1 AND key='lark_forward'", [page]);
    msgs = await read();
    expect(msgs.every((m) => m.vi_translation === null && m.original_vi === null)).toBe(true);
  });

  it('lưu bản dịch lúc chuyển về Lark vào đúng tin; ảnh gửi qua WhatsApp quét mã chuyển sang mediaId và xoá bản trên máy chủ', async () => {
    const anh = await mkUser(OPEN_ID);
    const conv = await mkConv(await mkPage(ON));
    const { defaultForwardDeps } = await import('../../src/inbox/lark-forward/forward.js');
    const row = (await db.one<{ id: number }>("SELECT id FROM messages WHERE conversation_id=$1 AND sender='customer'", [conv]))!.id;
    await defaultForwardDeps.saveTranslation(row, 'Bản dịch mới');
    expect((await db.one<{ v: string }>("SELECT meta->>'vi_translation' AS v FROM messages WHERE id=$1", [row]))!.v).toBe('Bản dịch mới');

    nextResult = { ok: true, messageId: 'WAMSG00001', attachmentMediaIds: ['3EB0IMAGE01'] };
    const f = new FormData();
    f.set('text', 'Ảnh đây ạ');
    f.set('client_key', 'key-direct-0010');
    f.append('files', new File([new Uint8Array(PNG)], 'a.png'));
    const r = await app(anh).request(`/inbox/conversations/${conv}/reply-files`, { method: 'POST', body: f });
    expect(r.status).toBe(200);
    const sentFile = sent[0]!.attachments![0]!;
    const [m] = await staffMsgs(conv);
    expect(m!.attachments).toEqual([expect.objectContaining({ type: 'image', mediaId: '3EB0IMAGE01' })]);
    expect(m!.attachments![0]).not.toHaveProperty('file_id');
    expect(await db.query('SELECT 1 FROM outgoing_attachments')).toHaveLength(0);
    expect(existsSync(path.join(uploads, sentFile.path))).toBe(false);
  });

  it('cầu nối không trả mã ảnh: giữ bản trên máy chủ như cũ', async () => {
    const anh = await mkUser(OPEN_ID);
    const conv = await mkConv(await mkPage(null));
    nextResult = { ok: true, messageId: 'WAMSG00002' };
    const f = new FormData();
    f.set('text', '');
    f.set('client_key', 'key-direct-0011');
    f.append('files', new File([new Uint8Array(PNG)], 'a.png'));
    expect((await app(anh).request(`/inbox/conversations/${conv}/reply-files`, { method: 'POST', body: f })).status).toBe(200);
    const [m] = await staffMsgs(conv);
    expect(m!.attachments![0]).toHaveProperty('file_id');
    expect(await db.query('SELECT 1 FROM outgoing_attachments')).toHaveLength(1);
    expect(existsSync(path.join(uploads, sent[0]!.attachments![0]!.path))).toBe(true);
  });
});
