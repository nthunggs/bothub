// Ảnh, tệp gắn sẵn vào mẫu trả lời nhanh, chạy trên Postgres thật (bản tạm tự dựng) và thư mục lưu trữ tạm:
// gắn (quyền, loại tệp, giới hạn số tệp), hiện ở cả hai danh sách mẫu, tải về, gỡ, xoá mẫu thì mất theo, dọn tệp mồ côi giữ tệp còn dùng.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { UserScope } from '../../src/server/access.js';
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
let settings: typeof import('../../src/server/api/pk/settings.js').pkSettingsRoutes;
let tools: typeof import('../../src/server/api/inbox-tools.js').inboxToolRoutes;
let files: typeof import('../../src/server/api/outgoing-files.js').outgoingFileRoutes;
let sweep: typeof import('../../src/inbox/file-sweep.js');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const png = (name = 'bang-gia.png'): File => new File([PNG], name, { type: 'image/png' });

function as(id: number, role: AuthUser['role'], sc: UserScope[]) {
  const user: AuthUser = { id, username: 'u', display_name: 'U', role, scopes: sc };
  const app = new Hono<AppEnv>();
  app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
  app.use('*', async (c, next) => (c.set('user', user), next()));
  app.route('/s', settings);
  app.route('/tools', tools);
  app.route('/inbox', files);
  return {
    app,
    json: async (method: string, url: string, body?: unknown) => {
      const r = await app.request(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    },
    upload: async (url: string, file: File) => {
      const form = new FormData();
      form.set('file', file, file.name);
      const r = await app.request(url, { method: 'POST', body: form });
      return { status: r.status, body: (await r.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- phản hồi JSON của bài kiểm
    },
  };
}

describe.skipIf(!bin)('ảnh, tệp gắn vào mẫu trả lời nhanh', () => {
  let page = 0;
  let lead: ReturnType<typeof as>;
  let agent: ReturnType<typeof as>;
  let outsider: ReturnType<typeof as>;
  let reply = 0;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgqrf-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    process.env.UPLOAD_DIR = path.join(dir, 'uploads');
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('040_quick_reply_files.sql');
    settings = (await import('../../src/server/api/pk/settings.js')).pkSettingsRoutes;
    tools = (await import('../../src/server/api/inbox-tools.js')).inboxToolRoutes;
    files = (await import('../../src/server/api/outgoing-files.js')).outgoingFileRoutes;
    sweep = await import('../../src/inbox/file-sweep.js');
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
    await db.query('TRUNCATE users, pages, quick_replies, quick_reply_files RESTART IDENTITY CASCADE');
    await sweep.runFileSweep(0); // tệp của ca trước không còn dòng DB: dọn để ca này đếm đúng
    page = Number((await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code) VALUES ('pg-1','Gian','facebook','meta','acc-1','FB·GVN') RETURNING id"))!.id);
    const mk = async (name: string): Promise<number> => Number((await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ($1,$1,'agent') RETURNING id", [name]))!.id);
    // Sửa mẫu trả lời nhanh là cài đặt hệ thống: người sửa trong bài là Quản trị của gian (biến giữ tên cũ)
    lead = as(await mk('lead'), 'agent', [{ role: 'admin', all: false, codes: ['FB·GVN'] }]);
    agent = as(await mk('agent'), 'agent', [{ role: 'agent', all: false, codes: ['FB·GVN'] }]);
    outsider = as(await mk('ngoai'), 'agent', []);
    reply = (await lead.json('POST', `/s/${page}/quick-replies`, { shortcut: 'banggia', blocks: ['Em gửi bảng giá ạ'] })).body.id;
  });

  it('gắn, xem ở hai danh sách, tải về đúng nội dung; Chăm sóc khách dùng được nhưng không gắn được; người ngoài không tải được', async () => {
    const up = await lead.upload(`/s/${page}/quick-replies/${reply}/files`, png());
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ kind: 'image', name: 'bang-gia.png', mime: 'image/png', size: PNG.length });
    expect((await agent.upload(`/s/${page}/quick-replies/${reply}/files`, png())).status).toBe(403);
    expect((await lead.upload(`/s/${page}/quick-replies/99999/files`, png())).status).toBe(404);
    expect((await lead.upload(`/s/${page}/quick-replies/${reply}/files`, new File([Buffer.from('MZ\x90\x00 chương trình')], 'virus.exe'))).status).toBe(400);

    const inSettings = (await lead.json('GET', `/s/${page}/quick-replies`)).body.items.find((r: { id: number }) => r.id === reply);
    expect(inSettings.files).toEqual([{ id: up.body.id, kind: 'image', name: 'bang-gia.png', mime: 'image/png', size: PNG.length }]);
    const inChat = (await agent.json('GET', '/tools/quick-replies')).body.items.find((r: { id: number }) => r.id === reply);
    expect(inChat.files).toHaveLength(1);

    const got = await agent.app.request(`/inbox/quick-reply-files/${up.body.id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await outsider.app.request(`/inbox/quick-reply-files/${up.body.id}`)).status).toBe(404);
    expect((await agent.app.request('/inbox/quick-reply-files/khong-phai-ma')).status).toBe(404);
  });

  it('tối đa 5 tệp mỗi mẫu; gỡ từng tệp; xoá mẫu thì tệp mất theo và việc dọn tệp mồ côi chỉ xoá tệp không còn dùng', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await lead.upload(`/s/${page}/quick-replies/${reply}/files`, png(`a${i}.png`))).body.id);
    expect((await lead.upload(`/s/${page}/quick-replies/${reply}/files`, png('a5.png'))).status).toBe(409);
    expect((await agent.json('DELETE', `/s/${page}/quick-replies/${reply}/files/${ids[0]}`)).status).toBe(403);
    expect((await lead.json('DELETE', `/s/${page}/quick-replies/${reply}/files/${ids[0]}`)).status).toBe(200);
    expect((await lead.json('DELETE', `/s/${page}/quick-replies/${reply}/files/${ids[0]}`)).status).toBe(404);
    // Dọn ngay (không chờ tuổi tệp): tệp vừa gỡ bị xoá, 4 tệp còn gắn được giữ
    expect(await sweep.runFileSweep(0)).toBe(1);
    expect((await agent.app.request(`/inbox/quick-reply-files/${ids[1]}`)).status).toBe(200);
    expect((await lead.json('DELETE', `/s/${page}/quick-replies/${reply}`)).status).toBe(200);
    expect(await db.query('SELECT 1 FROM quick_reply_files')).toHaveLength(0);
    expect(await sweep.runFileSweep(0)).toBe(4);
  });
});
