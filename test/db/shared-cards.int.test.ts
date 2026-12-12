// Thẻ Messenger/Instagram: dòng xem trước, ngữ cảnh AI, ghi thẻ vào tin cũ (script sửa 30 ngày) trên Postgres thật (bản tạm).
// Không có `initdb` và `postgres` trên máy thì bỏ qua cả file. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
let auto: typeof import('../../src/inbox/meta-auto.js');
let repo: typeof import('../../src/inbox/repo.js');
let sync: typeof import('../../src/inbox/shared-cards-sync.js');
let backfill: typeof import('../../src/inbox/shared-cards-backfill.js');

const IMG = 'https://scontent.xx.fbcdn.net/v/t45/ghost.jpg';
const CARD = { kind: 'product', title: 'GHOST Whey Protein 2Lbs', price: '1.350.000 ₫', image_url: IMG, retailer_id: '1234567' };
let n = 0;

const mkPage = async (): Promise<number> =>
  (await db.one<{ id: number }>("INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled) VALUES ($1,'Trang thử','facebook','meta',$2,$3,true) RETURNING id", [`pg-${++n}`, `acc-${n}`, `FB·${n}`]))!.id;
const mkConv = async (page: number, status = 'bot'): Promise<number> =>
  (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, status, last_preview, last_message_at, unread) VALUES ($1,$2,'inbox',$3,'Khách',$4,'[template]', now(), 1) RETURNING id", [page, `m:c-${++n}`, `k-${n}`, status]))!.id;
const addMsg = async (conv: number, sender: 'customer' | 'bot' | 'staff', over: { ext?: string; ago?: string; meta?: Record<string, unknown> | null; text?: string; staffUser?: boolean; atts?: unknown[] | null } = {}): Promise<number> => {
  const id = (await db.one<{ id: number }>(
    `INSERT INTO messages (conversation_id, external_id, sender, text, attachments, meta, at, created_at, send_status)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb, now() - $7::interval, now() - $7::interval, CASE WHEN $3 <> 'customer' THEN 'sent' END) RETURNING id`,
    [conv, over.ext ?? `mid-${++n}`, sender, over.text ?? '', JSON.stringify(over.atts === undefined ? [{ type: 'template' }] : over.atts), over.meta ? JSON.stringify(over.meta) : null, over.ago ?? '1 hour'],
  ))!.id;
  return id;
};
const metaOf = async (id: number) => (await db.one<{ meta: Record<string, unknown> | null }>('SELECT meta FROM messages WHERE id=$1', [id]))!.meta;
const convRow = (id: number) => db.one<Record<string, unknown>>('SELECT status, unread, waiting_since, alerted_at, last_message_at, last_preview, updated_at, assignee_user_id FROM conversations WHERE id=$1', [id]);

describe.skipIf(!bin)('thẻ Messenger/Instagram trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-cards-'));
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
    repo = await import('../../src/inbox/repo.js');
    sync = await import('../../src/inbox/shared-cards-sync.js');
    backfill = await import('../../src/inbox/shared-cards-backfill.js');
    auto = await import('../../src/inbox/meta-auto.js');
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
    await db.query('TRUNCATE pages, conversations, messages RESTART IDENTITY CASCADE');
    n = 0;
  });

  const inbound = (over: Partial<import('../../src/inbox/types.js').InboundMessage> = {}): import('../../src/inbox/types.js').InboundMessage => ({
    channel: 'meta', account: 'acc-1', platform: 'facebook', source: 'inbox', conversationId: 'm:psid-1', messageId: 'mid-in', sender: 'customer', text: '', attachments: [{ type: 'template' }],
    customerId: 'psid-1', customerName: 'Khách', at: new Date().toISOString(), meta: {}, dedupeKey: 'meta:facebook:mid-in', ...over,
  });

  it('tin khách có thẻ: dòng xem trước là tên thẻ; không có thẻ thì giữ nhãn cũ; messages.text vẫn rỗng', async () => {
    const page = await mkPage();
    const a = await repo.inboxRepo.ingest(page, inbound({ meta: { shared_cards: [CARD] } }));
    expect((await convRow(a.conv.id))!.last_preview).toBe('Thẻ sản phẩm: GHOST Whey Protein 2Lbs');
    expect((await db.one<{ text: string }>('SELECT text FROM messages WHERE id=$1', [a.messageId]))!.text).toBe('');
    const b = await repo.inboxRepo.ingest(page, inbound({ conversationId: 'm:psid-2', customerId: 'psid-2', messageId: 'mid-2', dedupeKey: 'k2' }));
    expect((await convRow(b.conv.id))!.last_preview).toBe('[template]');
  });

  it('ngữ cảnh AI có dòng diễn giải thẻ của khách và của shop; tin có chữ kèm thẻ giữ chữ; không đổi messages.text', async () => {
    const page = await mkPage();
    const c = await mkConv(page);
    const m1 = await addMsg(c, 'customer', { ago: '3 minutes', meta: { shared_cards: [CARD] } });
    await addMsg(c, 'staff', { ago: '2 minutes', meta: { shared_cards: [{ kind: 'generic', title: 'Combo tăng cơ', subtitle: 'Giá: 2.000.000đ' }] } });
    await addMsg(c, 'customer', { ago: '1 minutes', text: 'Còn hàng không shop', atts: null });
    const ctx = await repo.inboxRepo.context(c, 10);
    expect(ctx.map((x) => x.text)).toEqual([
      '[Khách gửi thẻ sản phẩm: GHOST Whey Protein 2Lbs, giá 1.350.000 ₫]',
      '[Shop gửi thẻ: Combo tăng cơ, Giá: 2.000.000đ]',
      'Còn hàng không shop',
    ]);
    expect((await db.one<{ text: string }>('SELECT text FROM messages WHERE id=$1', [m1]))!.text).toBe('');
  });

  it('ghi thẻ cho tin cuối: đổi dòng xem trước "[template]", không đổi trạng thái, chưa đọc, giờ, giờ cập nhật; tin không còn là tin cuối thì giữ nguyên dòng xem trước', async () => {
    const page = await mkPage();
    const c = await mkConv(page, 'staff');
    const m = await addMsg(c, 'customer', { ago: '0 seconds' });
    await db.query('UPDATE conversations SET last_message_at = (SELECT at FROM messages WHERE id=$1), waiting_since = now() WHERE id=$2', [m, c]);
    const before = await convRow(c);
    expect(await sync.storeSharedCards(m, [CARD] as never)).toBe(true);
    expect(await sync.storeSharedCards(m, [{ ...CARD, title: 'khác' }] as never)).toBe(false);
    const after = await convRow(c);
    expect(after).toMatchObject({ ...before, last_preview: 'Thẻ sản phẩm: GHOST Whey Protein 2Lbs' });
    expect((await metaOf(m))!.shared_cards).toEqual([CARD]);

    const c2 = await mkConv(page);
    const old = await addMsg(c2, 'customer', { ago: '2 hours' });
    await db.query("UPDATE conversations SET last_preview='Dạ shop chào anh' WHERE id=$1", [c2]);
    await sync.storeSharedCards(old, [CARD] as never);
    expect((await convRow(c2))!.last_preview).toBe('Dạ shop chào anh');
  });

  it('tính lại dòng xem trước của hội thoại (meta-auto) giữ tên thẻ', async () => {
    const page = await mkPage();
    const c = await mkConv(page);
    await addMsg(c, 'customer', { ago: '5 minutes', meta: { shared_cards: [CARD] } });
    await auto.recomputeMarks(c);
    expect((await convRow(c))!.last_preview).toBe('Thẻ sản phẩm: GHOST Whey Protein 2Lbs');
  });

  describe('script sửa tin cũ', () => {
    const graphWith = (cards: Record<string, unknown[]>) => async (_acc: string, mid: string) =>
      (cards[mid] ? { ok: true as const, cards: cards[mid] as never } : { ok: false as const, reason: 'not_found' as const });
    const deps = (g: ReturnType<typeof graphWith>) => ({ graph: g, sleep: async () => undefined });

    async function seed() {
      const page = await mkPage();
      const c = await mkConv(page);
      const ids = {
        customer: await addMsg(c, 'customer', { ext: 'mid-cust', ago: '2 days' }),
        page: await addMsg(c, 'staff', { ext: 'mid-page', ago: '1 day', meta: { app_id: '1111111' } }),
        ownCard: await addMsg(c, 'staff', { ext: 'mid-own', ago: '1 day', meta: { message_type: 'product_cards', product_cards: [{ title: 'x' }] } }),
        bot: await addMsg(c, 'bot', { ext: 'mid-bot', ago: '1 day' }),
        old: await addMsg(c, 'customer', { ext: 'mid-old', ago: '40 days' }),
        hasCards: await addMsg(c, 'customer', { ext: 'mid-has', ago: '1 day', meta: { shared_cards: [CARD] } }),
        noCard: await addMsg(c, 'customer', { ext: 'mid-none', ago: '3 days' }),
        text: await addMsg(c, 'customer', { ext: 'mid-img', ago: '3 days', atts: [{ type: 'image' }], text: 'ảnh' }),
      };
      return { c, ids };
    }

    it('xem trước: đếm tin khách và tin Trang do app khác gửi, hỏi thử Graph, không ghi gì', async () => {
      const { c, ids } = await seed();
      const g = vi.fn(graphWith({ 'mid-cust': [CARD], 'mid-page': [CARD] }));
      const before = await convRow(c);
      const r = await backfill.runSharedCardsBackfill({ apply: false }, { graph: g, sleep: async () => undefined });
      expect(r).toMatchObject({ applied: false, days: 30, candidates: { customer: 2, page: 1 }, probe: { asked: 3, withCards: 2, failed: 1 } });
      expect(await metaOf(ids.customer)).toBeNull();
      expect(await convRow(c)).toEqual(before);
    });

    it('áp dụng: ghi thẻ cho tin khách và tin Trang; tin botHub tự gửi, tin bot, tin quá 30 ngày không bị đụng; tin Graph không trả thẻ được đánh dấu', async () => {
      const { c, ids } = await seed();
      const before = await convRow(c);
      const g = vi.fn(graphWith({ 'mid-cust': [CARD], 'mid-page': [{ ...CARD, title: 'Thẻ Trang' }] }));
      const r = await backfill.runSharedCardsBackfill({ apply: true }, deps(g));
      expect(r).toMatchObject({ applied: true, stored: { customer: 1, page: 1 }, withoutCards: 1, retry: 0, stoppedByRateLimit: false });
      expect(g.mock.calls.map((x) => x[1]).sort()).toEqual(['mid-cust', 'mid-none', 'mid-page']);
      expect((await metaOf(ids.customer))!.shared_cards).toEqual([CARD]);
      expect((await metaOf(ids.page))).toMatchObject({ app_id: '1111111', shared_cards: [{ title: 'Thẻ Trang' }] });
      expect(await metaOf(ids.noCard)).toEqual({ shared_cards_checked: true });
      for (const k of ['ownCard', 'bot', 'old', 'text'] as const) expect((await metaOf(ids[k])) ?? {}).not.toHaveProperty('shared_cards');
      // Trạng thái hội thoại, chưa đọc, hàng chờ nhân viên: không đổi (dòng xem trước đổi vì tin cũ không phải tin cuối nên cũng không đổi)
      expect(await convRow(c)).toEqual(before);
    });

    it('chạy lại: không còn tin nào để làm, không gọi Graph, dữ liệu không đổi', async () => {
      const { c } = await seed();
      await backfill.runSharedCardsBackfill({ apply: true }, deps(graphWith({ 'mid-cust': [CARD], 'mid-page': [CARD] })));
      const snapshot = JSON.stringify(await db.query('SELECT id, meta FROM messages ORDER BY id'));
      const before = await convRow(c);
      const g = vi.fn(graphWith({}));
      const r = await backfill.runSharedCardsBackfill({ apply: true }, deps(g));
      expect(r).toMatchObject({ candidates: { customer: 0, page: 0 }, stored: { customer: 0, page: 0 }, withoutCards: 0 });
      expect(g).not.toHaveBeenCalled();
      expect(JSON.stringify(await db.query('SELECT id, meta FROM messages ORDER BY id'))).toBe(snapshot);
      expect(await convRow(c)).toEqual(before);
    });

    it('Meta báo hết hạn mức: dừng sớm, tin chưa hỏi không bị đánh dấu; lỗi tạm thì để hỏi lại lần sau', async () => {
      const { ids } = await seed();
      let calls = 0;
      const limited = async () => (++calls === 1 ? { ok: false as const, reason: 'graph_error' as const } : { ok: false as const, reason: 'rate_limited' as const });
      const r = await backfill.runSharedCardsBackfill({ apply: true }, { graph: limited, sleep: async () => undefined });
      expect(r).toMatchObject({ stoppedByRateLimit: true, retry: 1 });
      expect(calls).toBe(2);
      expect(await metaOf(ids.customer)).toBeNull();
      expect(await metaOf(ids.page)).toEqual({ app_id: '1111111' });
    });

    it('tham số số ngày không hợp lệ bị từ chối', async () => {
      await expect(backfill.runSharedCardsBackfill({ apply: false, days: 0 })).rejects.toThrow();
    });
  });

  it('thẻ botHub tự gửi (product_cards) không bị ảnh hưởng: dòng xem trước và ngữ cảnh như cũ', async () => {
    const page = await mkPage();
    const c = await mkConv(page);
    const id = (await repo.inboxRepo.insertOutgoing(c, 'staff', '', 'k-own', null, [], { message_type: 'product_cards', product_cards: [{ title: 'Whey', variant: null, price_vnd: 1000, image_url: null, url: null }] }))!;
    await repo.inboxRepo.markOutgoing(id, 'sent', 'mid-own-1', null);
    expect((await convRow(c))!.last_preview).toBe('Đã gửi thẻ sản phẩm');
    expect(await metaOf(id)).not.toHaveProperty('shared_cards');
    const ctx = await repo.inboxRepo.context(c, 5);
    expect(ctx.at(-1)?.text).toBe('');
  });
});
