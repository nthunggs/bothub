// Translator trên Postgres thật (bản tạm tự dựng): công tắc tổng và công tắc theo tài khoản, dịch tin khách khi mở hội thoại, dịch câu nhân viên gõ
// ở nền tảng khác WhatsApp, các loại tin không dịch, dịch hỏng thì không gửi, hạn giữ tệp theo nền tảng. Chạy: npm run test:db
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
const translateIn = vi.fn();
vi.mock('../../src/lib/translate/translate.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/translate/translate.js')>()),
  translateOutbound: (...a: unknown[]) => translate(...a),
  translateInbound: (...a: unknown[]) => translateIn(...a),
}));

const routerCall = vi.fn();
vi.mock('../../src/lib/ai-providers/router.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/ai-providers/router.js')>()),
  generateWithFallback: (...a: unknown[]) => routerCall(...a),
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

const CFG_ON = { enabled: true, model_mode: 'fast', model: '', tone: '', bot_reply_in_customer_language: false };

async function mkUser(openId: string | null = null, translatorOn = false): Promise<number> {
  return (await db.one<{ id: number }>('INSERT INTO users (username, display_name, role, lark_open_id, translator_on) VALUES ($1,$2,$3,$4,$5) RETURNING id', [`u-${++n}`, 'Người dùng', 'admin', openId, translatorOn]))!.id;
}
async function mkPage(platform = 'facebook', channel = 'meta', forward: Record<string, unknown> | null = null): Promise<number> {
  const id = (await db.one<{ id: number }>(
    'INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
    [`pg-${++n}`, 'Gian thử', platform, channel, `acc-${n}`, `T${n}`],
  ))!.id;
  if (forward) await db.query("INSERT INTO page_settings (page_id, key, value) VALUES ($1,'lark_forward',$2::jsonb)", [id, JSON.stringify(forward)]);
  return id;
}
async function mkConv(pageId: number, customerTexts: string[] = []): Promise<number> {
  const id = (await db.one<{ id: number }>(
    "INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at, last_customer_at) VALUES ($1,$2,'inbox','Khách','staff', now(), now()) RETURNING id",
    [pageId, `m:${++n}`],
  ))!.id;
  for (const [i, t] of customerTexts.entries()) {
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer',$2, now() - ($3 || ' seconds')::interval)", [id, t, String((customerTexts.length - i) * 10)]);
  }
  return id;
}
const setCfg = (v: Record<string, unknown>): Promise<void> => db.setSetting('translator', v);
function app(userId: number): Hono<AppEnv> {
  const user: AuthUser = { id: userId, username: 'u', display_name: 'u', role: 'admin', scopes: [] };
  const a = new Hono<AppEnv>();
  a.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message, ...e.extra }, e.status) : c.json({ error: e.message }, 500)));
  a.use('*', async (c, next) => (c.set('user', user), next()));
  a.route('/inbox', inbox);
  a.route('/pk', pkConv);
  a.route('/translator', translatorRoutes);
  return a;
}
const reply = (a: Hono<AppEnv>, conv: number, text: string, key: string, extra: Record<string, unknown> = {}) =>
  a.request(`/inbox/conversations/${conv}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, client_key: key, ...extra }) });
const staffMsgs = (conv: number) => db.query<{ text: string; meta: Record<string, unknown> | null }>("SELECT text, meta FROM messages WHERE conversation_id=$1 AND sender='staff' ORDER BY id", [conv]);
let translatorRoutes: typeof import('../../src/server/api/translator.js').translatorRoutes;

describe.skipIf(!bin)('Translator, trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgtrans-'));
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
    translatorRoutes = (await import('../../src/server/api/translator.js')).translatorRoutes;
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, outgoing_attachments, page_settings, settings, turns, usage_daily, usage_translate_daily RESTART IDENTITY CASCADE');
    sent.length = 0;
    nextResult = { ok: true, messageId: 'out1' };
    translate.mockReset();
    translate.mockResolvedValue({ lang: 'en', text: 'Yes, in stock.' });
    translateIn.mockReset();
    translateIn.mockImplementation(async (t: string) => ({ lang: /[一-鿿]/.test(t) ? 'zh' : 'en', vietnamese: `VI(${t})` }));
    n = 0;
  });

  describe('công tắc theo tài khoản', () => {
    it('mặc định tắt, công tắc tổng tắt thì không bật được và state luôn off', async () => {
      const u = await mkUser();
      const a = app(u);
      expect(await (await a.request('/translator/state')).json()).toEqual({ enabled: false, on: false });
      const put = await a.request('/translator/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: true }) });
      expect(put.status).toBe(409);
      expect((await db.one<{ t: boolean }>('SELECT translator_on AS t FROM users WHERE id=$1', [u]))!.t).toBe(false);
    });
    it('lưu theo tài khoản: bật một người không đổi người khác; công tắc tổng tắt thì state về off dù đã lưu', async () => {
      await setCfg(CFG_ON);
      const u1 = await mkUser();
      const u2 = await mkUser();
      const r = await app(u1).request('/translator/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: true }) });
      expect(r.status).toBe(200);
      expect(await (await app(u1).request('/translator/state')).json()).toEqual({ enabled: true, on: true });
      expect(await (await app(u2).request('/translator/state')).json()).toEqual({ enabled: true, on: false });
      await setCfg({ ...CFG_ON, enabled: false });
      expect(await (await app(u1).request('/translator/state')).json()).toEqual({ enabled: false, on: false });
    });
  });

  describe('dịch câu nhân viên gõ ở nền tảng khác WhatsApp', () => {
    it('khách viết tiếng Anh: dịch rồi gửi luôn, tin lưu câu đã dịch kèm câu gốc; tùy chọn dịch mọi ngôn ngữ', async () => {
      await setCfg({ ...CFG_ON, tone: 'thân thiện' });
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('instagram', 'meta'), ['Hello, is this available?']);
      const r = await reply(app(u), conv, 'Dạ còn hàng ạ', 'key-tr-0001');
      expect(r.status).toBe(200);
      expect(((await r.json()) as { text: string }).text).toBe('Yes, in stock.');
      expect(sent.map((s) => s.text)).toEqual(['Yes, in stock.']);
      expect(translate).toHaveBeenCalledWith('Dạ còn hàng ạ', ['Hello, is this available?'], 'en', undefined, { quality: 'fast', tone: 'thân thiện', anyLang: true });
      expect((await staffMsgs(conv))[0]).toMatchObject({ text: 'Yes, in stock.', meta: { original_vi: 'Dạ còn hàng ạ' } });
    });
    it('công tắc tổng tắt: 0 lượt gọi AI, gửi nguyên văn dù tài khoản đã lưu bật', async () => {
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('facebook', 'meta'), ['Hello, is this available?']);
      expect((await reply(app(u), conv, 'Dạ còn hàng ạ', 'key-tr-0002')).status).toBe(200);
      expect(sent.map((s) => s.text)).toEqual(['Dạ còn hàng ạ']);
      expect(translate).not.toHaveBeenCalled();
      expect(translateIn).not.toHaveBeenCalled();
    });
    it('người không bật Translate: gửi nguyên văn, không gọi AI', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, false);
      const conv = await mkConv(await mkPage('facebook', 'meta'), ['Hello, is this available?']);
      expect((await reply(app(u), conv, 'Dạ còn hàng ạ', 'key-tr-0003')).status).toBe(200);
      expect(sent[0]!.text).toBe('Dạ còn hàng ạ');
      expect(translate).not.toHaveBeenCalled();
    });
    it('khách viết tiếng Việt (có dấu hoặc không dấu) hoặc chưa có tin chữ: gửi nguyên văn, không gọi AI', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const page = await mkPage('zalo', 'zalo');
      const c1 = await mkConv(page, ['Shop ơi còn hàng không ạ']);
      const c2 = await mkConv(page, ['shop oi con hang khong a']);
      const c3 = await mkConv(page, []);
      const c4 = await mkConv(page, ['👍']);
      for (const [i, c] of [c1, c2, c3, c4].entries()) expect((await reply(app(u), c, `Dạ còn ạ ${i}`, `key-tr-001${i}`)).status).toBe(200);
      expect(sent.map((s) => s.text)).toEqual(['Dạ còn ạ 0', 'Dạ còn ạ 1', 'Dạ còn ạ 2', 'Dạ còn ạ 3']);
      expect(translate).not.toHaveBeenCalled();
    });
    it('dịch theo tin chữ gần nhất của khách: khách đổi sang tiếng Việt thì gửi nguyên văn', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('facebook', 'meta'), ['Hello there', 'Cho mình hỏi giá bao nhiêu vậy bạn']);
      expect((await reply(app(u), conv, 'Dạ 500k ạ', 'key-tr-0020')).status).toBe(200);
      expect(sent[0]!.text).toBe('Dạ 500k ạ');
      expect(translate).not.toHaveBeenCalled();
    });
    it('mẫu trả lời nhanh, câu gõ không phải tiếng Việt, thẻ sản phẩm: không dịch', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('facebook', 'meta'), ['Hello, is this available?']);
      expect((await reply(app(u), conv, 'Dạ shop gửi anh chị bảng giá ạ', 'key-tr-0030', { is_template: true })).status).toBe(200);
      expect((await reply(app(u), conv, 'Yes it is available', 'key-tr-0031')).status).toBe(200);
      expect(sent.map((s) => s.text)).toEqual(['Dạ shop gửi anh chị bảng giá ạ', 'Yes it is available']);
      expect(translate).not.toHaveBeenCalled();
    });
    it('dịch hỏng: không gửi, không ghi tin, báo translate_failed; gửi lại được khi AI chạy lại', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('facebook', 'meta'), ['Hello, is this available?']);
      translate.mockRejectedValue(new Error('AI down'));
      const r = await reply(app(u), conv, 'Dạ còn hàng ạ', 'key-tr-0040');
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ code: 'translate_failed' });
      expect(sent).toHaveLength(0);
      expect(await staffMsgs(conv)).toHaveLength(0);
      translate.mockResolvedValue({ lang: 'en', text: 'Yes, in stock.' });
      expect((await reply(app(u), conv, 'Dạ còn hàng ạ', 'key-tr-0040')).status).toBe(200);
      expect(sent).toHaveLength(1);
    });
    it('AI trả lại đúng câu tiếng Việt gốc: coi là dịch hỏng, không gửi', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('facebook', 'meta'), ['Hello, is this available?']);
      translate.mockResolvedValue({ lang: 'en', text: 'Dạ còn hàng ạ' });
      expect((await reply(app(u), conv, 'Dạ còn hàng ạ', 'key-tr-0050')).status).toBe(409);
      expect(sent).toHaveLength(0);
    });
    it('gian WhatsApp chuyển tin về Lark của anh: giữ luồng cũ (chỉ tiếng Anh, cài đặt gian), không gọi AI hai lần', async () => {
      await setCfg(CFG_ON);
      const anh = await mkUser(OPEN_ID, true);
      const conv = await mkConv(await mkPage('whatsapp_qr', 'whatsapp_qr', { ...ON, translate_quality: 'high', tone: 'trang trọng' }), ['How much is it?']);
      expect((await reply(app(anh), conv, 'Dạ 500k ạ', 'key-tr-0060')).status).toBe(200);
      expect(translate).toHaveBeenCalledTimes(1);
      expect(translate).toHaveBeenCalledWith('Dạ 500k ạ', ['How much is it?'], 'en', undefined, { quality: 'high', tone: 'trang trọng' });
      expect(sent[0]!.text).toBe('Yes, in stock.');
    });
    it('WhatsApp không thuộc luồng Lark của người gửi: Translator dịch mọi ngôn ngữ theo cài đặt của gian nếu có', async () => {
      await setCfg(CFG_ON);
      const nv = await mkUser('ou_other', true);
      const conv = await mkConv(await mkPage('whatsapp', 'meta', { ...ON, translate_quality: 'high', tone: 'trang trọng' }), ['你好，有货吗']);
      translate.mockResolvedValue({ lang: 'zh', text: '有货' });
      expect((await reply(app(nv), conv, 'Dạ còn hàng ạ', 'key-tr-0070')).status).toBe(200);
      expect(translate).toHaveBeenCalledWith('Dạ còn hàng ạ', ['你好，有货吗'], 'en', undefined, { quality: 'high', tone: 'trang trọng', anyLang: true });
      expect(sent[0]!.text).toBe('有货');
    });
  });

  describe('dịch tin khách khi mở hội thoại', () => {
    const texts = ['Hello, is this available?', '这个还有货吗？', 'Shop ơi còn hàng không ạ', 'shop oi con hang khong a', '👍', 'https://shopee.vn/a-i.1.2'];
    it('chỉ dịch tin nước ngoài, lưu vào tin; lần mở sau không gọi AI nữa; tin đã có bản dịch hoặc là thẻ không dịch', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const conv = await mkConv(await mkPage('instagram', 'meta'), texts);
      await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'customer','Nice product', '{\"message_type\":\"item\"}'::jsonb, now())", [conv]);
      await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','[Tệp: a.pdf]', now())", [conv]);
      await db.query("INSERT INTO messages (conversation_id, sender, text, meta, at) VALUES ($1,'customer','Already done', '{\"vi_translation\":\"Đã có\"}'::jsonb, now())", [conv]);
      await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'bot','I am a bot reply in English', now())", [conv]);
      const { translateRecentInbound } = await import('../../src/lib/translate/translator.js');
      const r = await translateRecentInbound(conv, u, (await db.one<{ page_id: number }>('SELECT page_id FROM conversations WHERE id=$1', [conv]))!.page_id);
      expect(r.items.map((i) => i.vi_translation).sort()).toEqual(['VI(Hello, is this available?)', 'VI(这个还有货吗？)']);
      expect(translateIn).toHaveBeenCalledTimes(2);
      const again = await translateRecentInbound(conv, u, 1);
      expect(again.items).toEqual([]);
      expect(translateIn).toHaveBeenCalledTimes(2);
      const saved = await db.query<{ text: string; v: string | null }>("SELECT text, meta->>'vi_translation' AS v FROM messages WHERE conversation_id=$1 AND sender='customer' ORDER BY id", [conv]);
      expect(saved.filter((m) => m.v).map((m) => m.text).sort()).toEqual(['Already done', 'Hello, is this available?', '这个还有货吗？']);
    });
    it('hai người mở cùng lúc: mỗi tin chỉ dịch một lần', async () => {
      await setCfg(CFG_ON);
      const u1 = await mkUser(null, true);
      const u2 = await mkUser(null, true);
      const page = await mkPage('instagram', 'meta');
      const conv = await mkConv(page, ['Hello', 'How much is it?']);
      translateIn.mockImplementation(async (t: string) => {
        await new Promise((r) => setTimeout(r, 30));
        return { lang: 'en', vietnamese: `VI(${t})` };
      });
      const { translateRecentInbound } = await import('../../src/lib/translate/translator.js');
      await Promise.all([translateRecentInbound(conv, u1, page), translateRecentInbound(conv, u2, page)]);
      expect(translateIn).toHaveBeenCalledTimes(2);
    });
    it('công tắc tổng tắt hoặc người không bật: 0 lượt gọi AI', async () => {
      const u = await mkUser(null, true);
      const off = await mkUser(null, false);
      const page = await mkPage('instagram', 'meta');
      const conv = await mkConv(page, ['Hello, is this available?']);
      const { translateRecentInbound } = await import('../../src/lib/translate/translator.js');
      expect((await translateRecentInbound(conv, u, page)).skipped).toBe('off');
      await setCfg(CFG_ON);
      expect((await translateRecentInbound(conv, off, page)).skipped).toBe('off');
      expect(translateIn).not.toHaveBeenCalled();
    });
    it('AI báo tin là tiếng Việt: đánh dấu đã kiểm, không hỏi lại; AI hỏng: giữ chỗ, không thử lại ngay', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const page = await mkPage('instagram', 'meta');
      const conv = await mkConv(page, ['Okela bro']);
      const { translateRecentInbound } = await import('../../src/lib/translate/translator.js');
      translateIn.mockResolvedValue({ lang: 'vi', vietnamese: null });
      await translateRecentInbound(conv, u, page);
      await translateRecentInbound(conv, u, page);
      expect(translateIn).toHaveBeenCalledTimes(1);
      const conv2 = await mkConv(page, ['Hello friend']);
      translateIn.mockReset();
      translateIn.mockRejectedValue(new Error('AI down'));
      expect((await translateRecentInbound(conv2, u, page)).items).toEqual([]);
      await translateRecentInbound(conv2, u, page);
      expect(translateIn).toHaveBeenCalledTimes(1);
    });
    it('khung chat: bản dịch hiện cho người bật Translate ở mọi gian, người không bật không thấy (gian không chuyển tin về Lark)', async () => {
      await setCfg(CFG_ON);
      const on = await mkUser(null, true);
      const off = await mkUser(null, false);
      const conv = await mkConv(await mkPage('instagram', 'meta'), ['Hello']);
      await db.query("UPDATE messages SET meta = '{\"vi_translation\":\"Xin chào\"}'::jsonb WHERE conversation_id=$1", [conv]);
      const read = async (uid: number): Promise<string | null> =>
        ((await (await app(uid).request(`/pk/conversations/${conv}`)).json()) as { messages: { vi_translation: string | null }[] }).messages[0]!.vi_translation;
      expect(await read(on)).toBe('Xin chào');
      expect(await read(off)).toBeNull();
      await setCfg({ ...CFG_ON, enabled: false });
      expect(await read(on)).toBeNull();
    });
  });

  describe('chi phí dịch ghi riêng', () => {
    it('cộng vào usage_daily và ghi riêng dòng dịch theo ngày', async () => {
      const p = (await db.one<{ id: number }>("INSERT INTO ai_providers (name, kind, model, enabled, position) VALUES ('AI thử','anthropic','m',true,0) RETURNING id"))!.id;
      const { recordTranslateUsage, monthTranslateCostVnd } = await import('../../src/lib/translate/usage.js');
      await recordTranslateUsage(p, { input: 100, output: 20, cacheRead: 0 }, 12.5);
      await recordTranslateUsage(p, { input: 10, output: 2, cacheRead: 0 }, 1.5, false);
      expect(await monthTranslateCostVnd()).toBe(14);
      expect((await db.one<{ c: string; calls: number }>('SELECT cost_vnd::text AS c, calls FROM usage_translate_daily'))).toMatchObject({ calls: 1 });
      expect(Number((await db.one<{ c: string }>('SELECT sum(cost_vnd)::text AS c FROM usage_daily'))!.c)).toBeCloseTo(14, 1);
    });
  });

  describe('dịch ngược câu của bot', () => {
    it('lưu ở turns.draft_vi; người bật Translate xem lại bản đó, không dịch lần hai', async () => {
      await setCfg(CFG_ON);
      const u = await mkUser(null, true);
      const pageId = await mkPage('facebook', 'meta');
      const { insertTurn } = await import('../../src/worker/repo.js');
      const { translateDraftFor } = await import('../../src/lib/translate/translator.js');
      const turn = await insertTurn({
        page_id: pageId, bot_id: null, conversation_id: 'c1', message_id: 'm1', source: 'inbox', customer_name: null, customer_message: '这个有货吗', context_messages: [], route: 'ai', template_id: null,
        ai_provider_id: null, ai_raw: null, draft_text: '有货，欢迎下单。', tools_used: null, guard_result: null, confidence: 'high', outcome: 'drafted', outcome_reason: null,
        platform_rule_note: null, usage: null, cost_vnd: null, latency_ms: null, draft_vi: 'Còn hàng, mời anh đặt ạ.',
      });
      expect((await db.one<{ v: string }>('SELECT draft_vi AS v FROM turns WHERE id=$1', [turn]))!.v).toBe('Còn hàng, mời anh đặt ạ.');
      expect(await translateDraftFor(turn, u, pageId)).toBe('Còn hàng, mời anh đặt ạ.');
      expect(translateIn).not.toHaveBeenCalled();
    });
    it('một lượt gọi mô hình nền, tiền ghi vào thống kê Translator và usage_daily, trả bản dịch và tiền của lượt', async () => {
      const p = (await db.one<{ id: number }>("INSERT INTO ai_providers (name, kind, model, enabled, position) VALUES ('AI thử','anthropic','m',true,0) RETURNING id"))!.id;
      const actual = await vi.importActual<typeof import('../../src/lib/translate/translate.js')>('../../src/lib/translate/translate.js');
      translateIn.mockImplementation((...a: Parameters<typeof actual.translateInbound>) => actual.translateInbound(...a));
      routerCall.mockResolvedValue({ reply: { lang: 'ko', translation: 'Vâng, còn hàng ạ.' }, usage: { input: 120, output: 30, cacheRead: 0 }, raw: {}, model: 'm', provider: { id: p, name: 'AI thử', kind: 'anthropic', model: 'm' }, costVnd: 4.5, attempts: [] });
      const { backTranslateReply } = await import('../../src/lib/translate/back-translate.js');
      expect(await backTranslateReply('네, 재고 있습니다.')).toEqual({ vi: 'Vâng, còn hàng ạ.', failure: null, costVnd: 4.5 });
      expect(routerCall).toHaveBeenCalledTimes(1);
      expect(await db.one<{ calls: number; c: string }>('SELECT calls, cost_vnd::text AS c FROM usage_translate_daily')).toMatchObject({ calls: 1, c: '4.5000' });
      expect(Number((await db.one<{ c: string }>('SELECT sum(cost_vnd)::text AS c FROM usage_daily'))!.c)).toBeCloseTo(4.5, 1);
      const { monthTranslateCostVnd } = await import('../../src/lib/translate/usage.js');
      expect(await monthTranslateCostVnd()).toBe(5);
    });
  });

  describe('hạn giữ tệp gửi đi theo nền tảng', () => {
    async function mkFile(platform: string, ageDays: number): Promise<number> {
      const page = await mkPage(platform, platform === 'facebook' ? 'meta' : 'whatsapp_qr');
      const conv = await mkConv(page);
      const id = (await db.one<{ id: number }>("INSERT INTO messages (conversation_id, sender, text, attachments, at) VALUES ($1,'staff','',$2::jsonb, now()) RETURNING id", [conv, JSON.stringify([{ type: 'file', file_id: `00000000-0000-4000-8000-0000000000${String(10 + ++n).slice(-2)}`, name: 'bao-gia.pdf' }])]))!.id;
      const fid = (await db.one<{ a: { file_id: string }[] }>('SELECT attachments AS a FROM messages WHERE id=$1', [id]))!.a[0]!.file_id;
      await db.query("INSERT INTO outgoing_attachments (id, message_id, position, kind, file_name, mime, size_bytes, sha256, storage_path, created_at) VALUES ($1,$2,0,'file','bao-gia.pdf','application/pdf',10,'x',$3, now() - ($4 || ' days')::interval)", [fid, id, `${fid}.pdf`, String(ageDays)]);
      return id;
    }
    it('WhatsApp 7 ngày, kênh khác 30 ngày; nhãn ghi đúng số ngày', async () => {
      const { expireOutgoingFiles, countExpiredOutgoing } = await import('../../src/inbox/outgoing-file-expiry.js');
      const waOld = await mkFile('whatsapp_qr', 8);
      const waNew = await mkFile('whatsapp_qr', 6);
      const fb10 = await mkFile('facebook', 10);
      const fb31 = await mkFile('facebook', 31);
      expect(await countExpiredOutgoing()).toBe(2);
      const r = await expireOutgoingFiles();
      expect(r.files).toBe(2);
      const el = async (id: number): Promise<Record<string, unknown>> => (await db.one<{ a: Record<string, unknown>[] }>('SELECT attachments AS a FROM messages WHERE id=$1', [id]))!.a[0]!;
      expect(await el(waOld)).toMatchObject({ expired: true, keep_days: 7, name: 'bao-gia.pdf' });
      expect(await el(fb31)).toMatchObject({ expired: true, keep_days: 30 });
      expect(await el(waNew)).toHaveProperty('file_id');
      expect(await el(fb10)).toHaveProperty('file_id');
      expect(await countExpiredOutgoing()).toBe(0);
    });
  });
});
