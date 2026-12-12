// Tin tự động của Meta học theo mẫu câu của Trang, lời chào mở đầu, gắn cờ muộn tính lại trạng thái, script sửa dữ liệu cũ: trên Postgres thật (bản tạm).
// Không có `initdb` và `postgres` trên máy thì bỏ qua cả file. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
type Auto = typeof import('../../src/inbox/meta-auto.js');
let dir = '';
let db: Db;
let auto: Auto;
let backfill: typeof import('../../src/inbox/meta-auto-backfill.js');

const APP = '263902037430900';
const greet = (name: string): string => `Chào ${name}! Cảm ơn bạn đã nhắn tin cho Gymplaza. Bạn cần tư vấn sản phẩm nào, shop hỗ trợ ngay nhé.`;
const NOTE = 'nhân viên đã trả lời trên sàn';
const NAMES = ['Hoa', 'Lan', 'Mai', 'Nam', 'Phúc', 'Quân', 'Sơn', 'Tuấn'];
let n = 0;

const mkPage = async (): Promise<number> =>
  (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,'Trang thử','facebook','meta',$2,$3,true) RETURNING id", [`pg-${++n}`, `acc-${n}`, `FB·${n}`]))!.id;
const mkConv = async (page: number, name: string, status = 'bot', note: string | null = null): Promise<number> =>
  (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, handoff_note, waiting_since) VALUES ($1,$2,'inbox',$3,$4,$5,$6,NULL) RETURNING id", [page, `m:c-${++n}`, `k-${n}`, name, status, note]))!.id;
/** at là biểu thức SQL tính từ now(), vd "now() - interval '1 hour'" */
const addMsg = async (conv: number, sender: 'customer' | 'bot' | 'staff', at: string, text: string, meta: Record<string, unknown> | null = null): Promise<number> =>
  (await db.one<{ id: number }>(`INSERT INTO messages (conversation_id, sender, text, meta, at, created_at, send_status) VALUES ($1,$2,$3,$4::jsonb, ${at}, ${at}, CASE WHEN $2 <> 'customer' THEN 'sent' END) RETURNING id`, [conv, sender, text, meta ? JSON.stringify(meta) : null]))!.id;
const agoSql = (min: number, secOffset = 0): string => `(now() - interval '${min} minutes' + interval '${secOffset} milliseconds')`;
const metaOf = async (id: number) => (await db.one<{ meta: Record<string, unknown> | null }>('SELECT meta FROM messages WHERE id=$1', [id]))!.meta;
const conv = (id: number) => db.one<{ status: string; handoff_note: string | null; waiting_since: Date | null; alerted_at: Date | null }>('SELECT status, handoff_note, waiting_since, alerted_at FROM conversations WHERE id=$1', [id]);

/** Một hội thoại có khách nhắn rồi lời chào của app hộp thư Meta về sau gap ms; flag = đã gắn cờ tự động (và học mẫu). */
async function greeted(page: number, name: string, minAgo: number, gapMs: number, flag: boolean, opts: { status?: string; note?: string | null } = {}): Promise<{ c: number; m: number }> {
  const c = await mkConv(page, name, opts.status ?? 'bot', opts.note ?? null);
  await addMsg(c, 'customer', agoSql(minAgo), 'Cho mình hỏi giá');
  const m = await addMsg(c, 'staff', agoSql(minAgo, gapMs), greet(name), { app_id: APP });
  if (flag) await auto.flagAuto(m);
  return { c, m };
}

describe.skipIf(!bin)('tin tự động của Meta học theo Trang trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-auto-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('068_meta_auto_patterns.sql');
    auto = await import('../../src/inbox/meta-auto.js');
    backfill = await import('../../src/inbox/meta-auto-backfill.js');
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
    await db.query('TRUNCATE pages, conversations, messages, meta_auto_patterns RESTART IDENTITY CASCADE');
    n = 0;
  });

  it('mẫu đã thấy ở đủ 5 hội thoại khác của Trang thì tin cùng mẫu cách khách 3,26 giây là tự động; mới 4 hội thoại thì chưa', async () => {
    const page = await mkPage();
    for (let i = 0; i < 4; i++) await greeted(page, NAMES[i]!, 600 + i, 2000, true);
    const late = await greeted(page, 'Dũng', 30, 3260, false);
    // Có tin trả lời thật trước đó trong 12 giờ nên luật mồi không áp dụng; chỉ còn mẫu
    await addMsg(late.c, 'staff', agoSql(300), 'Dạ chào anh', { app_id: APP });
    const ask = () => auto.isAutoByLearning({ pageId: page, conversationId: late.c, messageRowId: late.m, at: new Date(Date.now() - 30 * 60_000 + 3260).toISOString(), text: greet('Dũng'), customerName: 'Dũng' });
    expect(await ask()).toBe(false);
    await greeted(page, 'Phúc', 700, 9000, true);
    expect(await ask()).toBe(true);
  });

  it('mẫu của Trang này không áp dụng cho Trang khác; câu nhân viên gõ tay khác mẫu không bị gắn', async () => {
    const page = await mkPage();
    for (let i = 0; i < 5; i++) await greeted(page, NAMES[i]!, 600 + i, 2000, true);
    const other = await mkPage();
    const o = await greeted(other, 'Dũng', 30, 3260, false);
    await addMsg(o.c, 'staff', agoSql(300), 'Dạ chào anh', { app_id: APP });
    const at = new Date(Date.now() - 30 * 60_000 + 3260).toISOString();
    expect(await auto.isAutoByLearning({ pageId: other, conversationId: o.c, messageRowId: o.m, at, text: greet('Dũng'), customerName: 'Dũng' })).toBe(false);
    const mine = await greeted(page, 'Dũng', 40, 3260, false);
    await addMsg(mine.c, 'staff', agoSql(400), 'Dạ chào anh', { app_id: APP });
    const typed = await addMsg(mine.c, 'staff', agoSql(40, 5000), 'Dạ anh ở khu vực nào ạ? Em báo giá liền cho mình nhé', { app_id: APP });
    expect(await auto.isAutoByLearning({ pageId: page, conversationId: mine.c, messageRowId: typed, at: new Date(Date.now() - 40 * 60_000 + 5000).toISOString(), text: 'Dạ anh ở khu vực nào ạ? Em báo giá liền cho mình nhé', customerName: 'Dũng' })).toBe(false);
  });

  it('luật mồi: tin đầu của Page sau tin khách mở đầu, trong 10 giây thì tự động; quá 10 giây, đã có tin Page trong 12 giờ, hay không phải tin đầu thì không', async () => {
    const page = await mkPage();
    const t = async (gapMs: number, prior: string | null, before: boolean): Promise<boolean> => {
      const c = await mkConv(page, 'Khách');
      if (prior) await addMsg(c, 'staff', prior, 'Dạ chào anh', { app_id: APP });
      await addMsg(c, 'customer', agoSql(20), 'Cho mình hỏi giá');
      if (before) await addMsg(c, 'staff', agoSql(20, 1000), 'Tin đầu tiên', { app_id: APP });
      const m = await addMsg(c, 'staff', agoSql(20, gapMs), 'Xin chào, shop có thể giúp gì cho bạn', { app_id: APP });
      return auto.isOpeningGreeting(c, m, new Date(Date.now() - 20 * 60_000 + gapMs).toISOString());
    };
    expect(await t(8000, null, false)).toBe(true);
    expect(await t(3260, "now() - interval '13 hours'", false)).toBe(true);
    expect(await t(12_000, null, false)).toBe(false);
    expect(await t(3000, "now() - interval '2 hours'", false)).toBe(false);
    expect(await t(3000, null, true)).toBe(false);
  });

  it('gắn cờ muộn: hội thoại bị ghi nhầm "nhân viên đã trả lời" chưa có câu trả lời thật quay lại chờ từ lúc khách nhắn; có trả lời thật thì giữ nguyên', async () => {
    const page = await mkPage();
    const a = await greeted(page, 'An', 30, 3260, false, { status: 'staff', note: NOTE });
    const b = await greeted(page, 'Bình', 30, 3260, false, { status: 'staff', note: NOTE });
    await addMsg(b.c, 'staff', agoSql(20), 'Dạ em tư vấn anh nhé', { app_id: APP });
    await auto.flagAuto(a.m);
    await auto.flagAuto(b.m);
    expect(await auto.reconcileLateAuto(a.c)).toBe(true);
    expect(await auto.reconcileLateAuto(b.c)).toBe(false);
    const ca = (await conv(a.c))!;
    expect(ca.status).toBe('staff');
    expect(ca.handoff_note).toContain('chưa ai trả lời');
    expect(ca.waiting_since).not.toBeNull();
    expect(ca.alerted_at).toBeNull();
    expect((await conv(b.c))!.handoff_note).toBe(NOTE);
    // Chạy lại không đổi gì thêm
    expect(await auto.reconcileLateAuto(a.c)).toBe(false);
  });

  it('script sửa dữ liệu cũ: xem trước không ghi gì; áp dụng chỉ gắn cờ và đổi trạng thái từ mốc since, tin cũ hơn để nguyên', async () => {
    const page = await mkPage();
    for (let i = 0; i < 5; i++) await greeted(page, NAMES[i]!, 60 * 24 * 10 + i, 2000, true);
    // Trong mốc: A chưa ai trả lời thật; B có nhân viên trả lời thật sau đó. Trước mốc: C
    const a = await greeted(page, 'An', 120, 3260, false, { status: 'staff', note: NOTE });
    const b = await greeted(page, 'Bình', 100, 6000, false, { status: 'staff', note: NOTE });
    await addMsg(b.c, 'staff', agoSql(90), 'Dạ em tư vấn anh nhé', { app_id: APP });
    const old = await greeted(page, 'Cúc', 60 * 24 * 5, 6000, false, { status: 'staff', note: NOTE });
    // Tin nhân viên gõ tay khác mẫu trong mốc: không gắn
    const typedConv = await mkConv(page, 'Dung', 'staff', NOTE);
    await addMsg(typedConv, 'staff', agoSql(300), 'Dạ chào anh', { app_id: APP });
    await addMsg(typedConv, 'customer', agoSql(80), 'Cho mình hỏi giá');
    const typed = await addMsg(typedConv, 'staff', agoSql(80, 5000), 'Dạ anh ở khu vực nào ạ? Em báo giá liền cho mình nhé', { app_id: APP });
    // Hai tin cùng mẫu trong một hội thoại (lời chào lặp): học một lần, không làm câu ghi mẫu lỗi
    const dup = await greeted(page, 'Hoa', 60 * 24 * 9, 2000, true);
    await auto.flagAuto(await addMsg(dup.c, 'staff', agoSql(60 * 24 * 9, 2500), greet('Hoa'), { app_id: APP }));
    await db.query('TRUNCATE meta_auto_patterns'); // bảng mẫu mới chưa có gì: script phải tự học từ tin đã gắn cờ
    const since = new Date(Date.now() - 3 * 86_400_000).toISOString();

    const dry = await backfill.runMetaAutoBackfill({ apply: false, since });
    expect(dry.applied).toBe(false);
    expect(dry.days.reduce((s, d) => s + d.flagged, 0)).toBe(2);
    expect(dry.conversationsReverted).toBe(1);
    expect(dry.olderMatchedNotTouched).toBe(1);
    expect(dry.before.staffRepliedConversations).toBe(4);
    expect(dry.after.staffRepliedConversations).toBe(3);
    expect((await db.one<{ n: number }>('SELECT count(*) AS n FROM meta_auto_patterns'))!.n).toBe(0);
    expect(await metaOf(a.m)).toEqual({ app_id: APP });
    expect((await conv(a.c))!.handoff_note).toBe(NOTE);

    const real = await backfill.runMetaAutoBackfill({ apply: true, since });
    expect(real.conversationsReverted).toBe(1);
    expect(await metaOf(a.m)).toEqual({ app_id: APP, auto: 'meta' });
    expect(await metaOf(b.m)).toEqual({ app_id: APP, auto: 'meta' });
    expect(await metaOf(old.m)).toEqual({ app_id: APP });
    expect(await metaOf(typed)).toEqual({ app_id: APP });
    const ca = (await conv(a.c))!;
    expect(ca.handoff_note).toContain('chưa ai trả lời');
    expect(ca.alerted_at).not.toBeNull();
    expect((await conv(b.c))!.handoff_note).toBe(NOTE);
    expect((await conv(old.c))!.handoff_note).toBe(NOTE);
    // Chạy lần hai: không còn gì để sửa
    const again = await backfill.runMetaAutoBackfill({ apply: true, since });
    expect(again.days).toEqual([]);
    expect(again.conversationsReverted).toBe(0);
  });
});
