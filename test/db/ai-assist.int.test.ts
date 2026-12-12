// Trợ lý soạn trả lời trong khung chat: Postgres thật (bản tạm tự dựng), AI giả (không gọi mạng).
// Soạn rồi lưu nháp mới nhất, không đổi trạng thái hay người giữ hội thoại, không ghi lượt bot, chi phí vào usage không tính lượt;
// tắt hoặc ngoài danh sách gian thì không dùng được; giới hạn lượt mỗi ngày; người khác đang giữ thì từ chối; AI lỗi thì không lưu. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';
import type { AssistReply } from '../../src/inbox/ai-assist.js';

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

let dir: string | null = null;
type Db = typeof import('../../src/db/index.js');
let db: Db;
let routes: typeof import('../../src/server/api/ai-assist.js');
let pageId = 0;
let convId = 0;
let uid = 0;
let aiCalls = 0;
let aiReply: AssistReply | Error = { tra_loi: 'Dạ shop còn hàng ạ', gia_nhac_toi: [], ghi_chu: '' };

const appFor = (codes: string[], userId = uid) => {
  const user: AuthUser = { id: userId, username: `nv${userId}`, display_name: `NV ${userId}`, role: 'agent', scopes: [{ role: 'agent', all: false, codes }] };
  const app = new Hono<AppEnv>();
  app.onError((e, cx) => (e instanceof HttpError ? cx.json({ error: e.message }, e.status) : cx.json({ error: e.message }, 500)));
  app.use('*', async (cx, next) => (cx.set('user', user), next()));
  app.route('/inbox', routes.aiAssistRoutes);
  return app;
};
const draft = (app = appFor(['FB·A'])) => app.request(`/inbox/conversations/${convId}/ai-assist/draft`, { method: 'POST' });
const setAssist = (v: Record<string, unknown>) => db.query("INSERT INTO settings (key, value) VALUES ('ai_assist', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);

describe.skipIf(!bin)('trợ lý soạn trả lời (Postgres thật)', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgassist-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    await (await import('../../src/db/migrate.js')).migrate();
    routes = await import('../../src/server/api/ai-assist.js');
    routes.assistDeps.runAi = async () => {
      aiCalls++;
      if (aiReply instanceof Error) throw aiReply;
      return { reply: aiReply, usage: { input: 900, output: 80, cacheRead: 0 }, raw: aiReply, model: 'm', provider: { id: 1, name: 'AI giả', kind: 'anthropic', model: 'm' }, costVnd: 4, attempts: [] };
    };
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, settings, usage_daily, ai_providers, ai_assist_daily, turns RESTART IDENTITY CASCADE');
    routes.assistLimiter.reset();
    aiCalls = 0;
    aiReply = { tra_loi: 'Dạ shop còn hàng ạ', gia_nhac_toi: [], ghi_chu: '' };
    await db.query("INSERT INTO ai_providers (id, name, kind, model) VALUES (1, 'AI giả', 'anthropic', 'm')");
    uid = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv','NV','agent') RETURNING id"))!.id;
    pageId = (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ('meta:a','Cửa hàng A','facebook','meta','a','FB·A',true) RETURNING id"))!.id;
    convId = (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_name, status, last_message_at) VALUES ($1,'c1','inbox','Lan','staff', now()) RETURNING id", [pageId]))!.id;
    await db.query("INSERT INTO messages (conversation_id, sender, text, at) VALUES ($1,'customer','Whey vani còn không shop', now())", [convId]);
  });

  it('soạn rồi lưu nháp; trạng thái, người giữ không đổi; không ghi lượt bot; chi phí vào usage không tính lượt', async () => {
    const before = await db.one('SELECT status, assignee_user_id FROM conversations WHERE id=$1', [convId]);
    const g0 = await appFor(['FB·A']).request(`/inbox/conversations/${convId}/ai-assist`);
    expect(await g0.json()).toEqual({ enabled: true, draft: null });
    const r = await draft();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ text: 'Dạ shop còn hàng ạ', note: '' });
    const g1 = await (await appFor(['FB·A']).request(`/inbox/conversations/${convId}/ai-assist`)).json();
    expect(g1).toMatchObject({ enabled: true, draft: { text: 'Dạ shop còn hàng ạ', by: 'NV' } });
    expect(await db.one('SELECT status, assignee_user_id FROM conversations WHERE id=$1', [convId])).toEqual(before);
    expect(await db.one('SELECT count(*)::int AS n FROM turns')).toEqual({ n: 0 });
    expect(await db.one('SELECT turns, input_tokens::int AS i, cost_vnd::float AS cost FROM usage_daily')).toEqual({ turns: 0, i: 900, cost: 4 });
    expect(await db.one('SELECT count(*)::int AS n FROM messages WHERE conversation_id=$1', [convId])).toEqual({ n: 1 });
  });

  it('ngoài phạm vi gian thì 404; tắt hay ngoài danh sách gian thì không dùng được', async () => {
    expect((await appFor(['KHAC']).request(`/inbox/conversations/${convId}/ai-assist`)).status).toBe(404);
    await setAssist({ enabled: true, page_ids: [pageId + 99] });
    expect(await (await appFor(['FB·A']).request(`/inbox/conversations/${convId}/ai-assist`)).json()).toEqual({ enabled: false, draft: null });
    expect((await draft()).status).toBe(403);
    await setAssist({ enabled: false });
    expect((await draft()).status).toBe(403);
    expect(aiCalls).toBe(0);
  });

  it('giới hạn lượt mỗi ngày toàn hệ thống', async () => {
    await setAssist({ daily_limit: 1 });
    expect((await draft()).status).toBe(200);
    const r = await draft();
    expect(r.status).toBe(429);
    expect(aiCalls).toBe(1);
  });

  it('người khác đang giữ hội thoại thì từ chối, không gọi AI', async () => {
    const other = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv2','NV2','agent') RETURNING id"))!.id;
    await db.query('UPDATE conversations SET assignee_user_id=$2, assigned_at=now() WHERE id=$1', [convId, other]);
    expect((await draft()).status).toBe(409);
    expect(aiCalls).toBe(0);
  });

  it('AI lỗi: báo lỗi rõ, không lưu nháp', async () => {
    aiReply = new Error('Mọi AI đều lỗi');
    const r = await draft();
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain('Mọi AI đều lỗi');
    expect(await db.one('SELECT count(*)::int AS n FROM ai_assist_drafts')).toEqual({ n: 0 });
  });
});
