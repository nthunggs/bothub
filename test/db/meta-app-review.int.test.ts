// Chuẩn bị Meta App Review trên Postgres thật (bản tạm tự dựng): hai app Meta song song (token theo app, gian cũ vẫn dùng token app cũ),
// lịch dọn thêm đợt gửi hàng loạt, đánh giá page, tệp xuất tin; nút "Xoá dữ liệu khách" xoá đúng khách, không đụng khách khác.
// Không gọi Meta thật. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

const APP2 = '2208000000000004';
type Db = typeof import('../../src/db/index.js');
let dir = '';
let db: Db;
let crypto: typeof import('../../src/lib/crypto.js');
let credentialFor: typeof import('../../src/channels/meta/send.js').credentialFor;
let runRetention: typeof import('../../src/worker/retention.js').runRetention;
let routes: typeof import('../../src/server/api/pk/conversation.js').pkConversationRoutes;

describe.skipIf(!bin)('Meta App Review trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-review-'));
    const port = await freePort();
    const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
    const run = (cmd: string, args: string[]): void => void execFileSync(path.join(bin!, cmd), args, { env, stdio: 'pipe' });
    run('initdb', ['-D', path.join(dir, 'data'), '-U', 'tester', '--auth=trust', '-E', 'UTF8', '--locale=C']);
    run('pg_ctl', ['-D', path.join(dir, 'data'), '-o', `-p ${port} -c unix_socket_directories= -c listen_addresses=127.0.0.1 -c fsync=off`, '-l', path.join(dir, 'pg.log'), '-w', 'start']);
    process.env.DATABASE_URL = `postgres://tester@127.0.0.1:${port}/postgres`;
    process.env.DEMO_MODE = 'false';
    db = await import('../../src/db/index.js');
    const { migrate } = await import('../../src/db/migrate.js');
    expect(await migrate()).toContain('027_meta_two_apps.sql');
    crypto = await import('../../src/lib/crypto.js');
    credentialFor = (await import('../../src/channels/meta/send.js')).credentialFor;
    runRetention = (await import('../../src/worker/retention.js')).runRetention;
    routes = (await import('../../src/server/api/pk/conversation.js')).pkConversationRoutes;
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
    await db.query(
      `TRUNCATE users, pages, conversations, messages, events, audit_log, turns, comment_rules, comment_rule_actions, private_replies, broadcasts,
       broadcast_recipients, channel_credentials, channel_conv_map, page_reviews, pk_stat_exports, cs_score_runs, cs_scores, bridge_cards RESTART IDENTITY CASCADE`,
    );
  });

  let n = 0;
  const page = async (platform: string, ext: string, appId: string | null = null): Promise<number> =>
    (await db.one<{ id: number }>(
      "INSERT INTO pages (pancake_page_id, name, platform, channel_kind, external_id, code, enabled, meta_app_id) VALUES ($1,$2,$3,'meta',$2,$4,true,$5) RETURNING id",
      [`meta:${ext}`, ext, platform, `C${++n}`, appId],
    ))!.id;
  const cred = (account: string, token: string, appId: string | null) =>
    db.query(
      `INSERT INTO channel_credentials (kind, account_id, token_enc, info, meta_app_id) VALUES ('meta', $1, $2, '{}'::jsonb, $3)
       ON CONFLICT (kind, account_id, meta_app_id) DO UPDATE SET token_enc = EXCLUDED.token_enc`,
      [account, crypto.encrypt(token), appId],
    );

  describe('hai app Meta', () => {
    it('một tài khoản giữ token của cả hai app; nối lại cùng app thì đè đúng dòng đó, không tạo dòng thứ hai', async () => {
      await cred('100001', 'legacy-1', null);
      await cred('100001', 'app2-1', APP2);
      await cred('100001', 'legacy-2', null);
      const rows = await db.query<{ meta_app_id: string | null; token_enc: string }>("SELECT meta_app_id, token_enc FROM channel_credentials WHERE account_id='100001' ORDER BY meta_app_id NULLS FIRST");
      expect(rows.map((r) => [r.meta_app_id, crypto.decrypt(r.token_enc)])).toEqual([[null, 'legacy-2'], [APP2, 'app2-1']]);
      await expect(db.query("INSERT INTO channel_credentials (kind, account_id, token_enc) VALUES ('meta', '100001', 'x')")).rejects.toThrow();
    });
    it('gian chọn token theo app của gian: gian cũ (null) vẫn token app cũ, gian app mới dùng token app mới, chưa có gian thì app cũ', async () => {
      await cred('100001', 'legacy-1', null);
      await cred('100001', 'app2-1', APP2);
      await cred('100002', 'legacy-2', null);
      await cred('100002', 'app2-2', APP2);
      await cred('100003', 'legacy-3', null);
      await page('facebook', '100001');
      await page('facebook', '100002', APP2);
      expect((await credentialFor('100001'))?.token).toBe('legacy-1');
      expect((await credentialFor('100002'))?.token).toBe('app2-2');
      expect((await credentialFor('100003'))?.token).toBe('legacy-3');
      // Gian app mới mà chưa có token app mới thì báo chưa nối, không lén dùng token app cũ
      await page('facebook', '100004', APP2);
      await cred('100004', 'legacy-4', null);
      expect(await credentialFor('100004')).toBeNull();
    });
  });

  describe('lịch dọn dữ liệu', () => {
    it('đợt gửi hàng loạt đã xong quá hạn bị xoá cùng người nhận; đợt đang chạy và đợt mới giữ nguyên', async () => {
      const p = await page('facebook', '200001');
      const conv = (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, last_message_at) VALUES ($1,'m:k1','inbox','k1','Lan', now()) RETURNING id", [p]))!.id;
      const bc = async (status: string, endedDaysAgo: number): Promise<number> => {
        const id = (await db.one<{ id: number }>(
          `INSERT INTO broadcasts (text, page_ids, status, created_at, finished_at) VALUES ('Khuyến mãi', $1, $2, now() - make_interval(days => $3 + 1), CASE WHEN $2 = 'running' THEN NULL ELSE now() - make_interval(days => $3) END) RETURNING id`,
          [[p], status, endedDaysAgo],
        ))!.id;
        await db.query("INSERT INTO broadcast_recipients (broadcast_id, page_id, conversation_id, customer_key, customer_name, status) VALUES ($1,$2,$3,'k1','Lan','sent')", [id, p, conv]);
        return id;
      };
      const oldDone = await bc('done', 120);
      const oldStopped = await bc('stopped', 95);
      const running = await bc('running', 200);
      const fresh = await bc('done', 10);
      await db.query("INSERT INTO page_reviews (page_id, external_id, review_text, reviewer_name, created_at) VALUES ($1,'old','cũ','An', now() - interval '100 days'), ($1,'new','mới','Bình', now() - interval '5 days')", [p]);
      await db.query("INSERT INTO pk_stat_exports (page_ids, from_at, to_at, content, created_at) VALUES ($1, now(), now(), 'x', now() - interval '31 days'), ($1, now(), now(), 'y', now())", [[p]]);
      const r = await runRetention();
      expect(r).toMatchObject({ broadcasts: 2, broadcastRecipients: 2, pageReviews: 1, statExports: 1 });
      expect((await db.query<{ id: number }>('SELECT id FROM broadcasts ORDER BY id')).map((x) => Number(x.id))).toEqual([running, fresh]);
      expect((await db.query<{ broadcast_id: number }>('SELECT broadcast_id FROM broadcast_recipients ORDER BY broadcast_id')).map((x) => Number(x.broadcast_id))).toEqual([running, fresh]);
      expect(await db.one('SELECT 1 FROM broadcasts WHERE id = ANY($1::bigint[])', [[oldDone, oldStopped]])).toBeNull();
      expect((await db.query<{ external_id: string }>('SELECT external_id FROM page_reviews')).map((x) => x.external_id)).toEqual(['new']);
      expect((await db.query<{ content: string }>('SELECT content FROM pk_stat_exports')).map((x) => x.content)).toEqual(['y']);
    });

    it('nhật ký xử lý tin giữ 60 ngày dù retention_days là bao nhiêu; tin nhắn vẫn theo retention_days', async () => {
      const p = await page('facebook', '200002');
      const conv = (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, last_message_at) VALUES ($1,'m:k2','inbox','k2','Lan', now()) RETURNING id", [p]))!.id;
      const pp = (await db.one<{ pancake_page_id: string }>('SELECT pancake_page_id FROM pages WHERE id=$1', [p]))!.pancake_page_id;
      try {
        for (const days of [90, 365]) {
          await db.setSetting('retention_days', days);
          await db.query('DELETE FROM events WHERE dedupe_key LIKE $1', ['keep-test:%']);
          await db.query('DELETE FROM messages WHERE conversation_id = $1', [conv]);
          for (const age of [61, 59]) {
            await db.query("INSERT INTO events (dedupe_key, pancake_page_id, event_type, payload, status, received_at) VALUES ($1,$2,'inbox','{}'::jsonb,'done', now() - make_interval(days => $3))", [`keep-test:${age}`, pp, age]);
            await db.query("INSERT INTO messages (conversation_id, external_id, sender, text, at) VALUES ($1,$2,'customer','x', now() - make_interval(days => $3))", [conv, `keep-msg-${age}`, age]);
          }
          const r = await runRetention();
          expect(r.events).toBe(1);
          expect((await db.query<{ dedupe_key: string }>("SELECT dedupe_key FROM events WHERE dedupe_key LIKE 'keep-test:%'")).map((x) => x.dedupe_key)).toEqual(['keep-test:59']);
          expect((await db.query<{ external_id: string }>('SELECT external_id FROM messages WHERE conversation_id = $1 ORDER BY external_id', [conv])).map((x) => x.external_id)).toEqual(['keep-msg-59', 'keep-msg-61']);
        }
      } finally {
        await db.setSetting('retention_days', 90);
      }
    });
  });

  describe('xoá dữ liệu khách', () => {
    let admin = 0;
    let agent = 0;
    const call = (userId: number, role: AuthUser['role']) => {
      const user: AuthUser = { id: userId, username: 'u', display_name: 'U', role, scopes: [{ role: 'admin', all: true, codes: [] }] };
      const app = new Hono<AppEnv>();
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
      app.use('*', async (c, next) => (c.set('user', user), next()));
      app.route('/a', routes);
      return (convId: number) => app.request(`/a/conversations/${convId}/customer-data`, { method: 'DELETE' });
    };

    /** Một khách trên một gian: hội thoại, tin, lượt bot, sự kiện, việc luật bình luận, nhắn riêng, người nhận tin hàng loạt, bản đồ Pancake. */
    async function seedCustomer(pageId: number, cust: string, name: string, broadcastId: number): Promise<number> {
      const pp = (await db.one<{ pancake_page_id: string }>('SELECT pancake_page_id FROM pages WHERE id=$1', [pageId]))!.pancake_page_id;
      const ext = `m:${cust}`;
      const conv = (await db.one<{ id: number }>(
        `INSERT INTO conversations (page_id, external_id, source, customer_external_id, customer_name, customer_phone, customer_avatar_url, last_message_at)
         VALUES ($1,$2,'inbox',$3,$4,'0901234567','https://scontent.xx.fbcdn.net/a.jpg', now()) RETURNING id`,
        [pageId, ext, cust, name],
      ))!.id;
      await db.query("INSERT INTO messages (conversation_id, external_id, sender, text, attachments, at) VALUES ($1,$2,'customer','Còn hàng không', '[{\"type\":\"image\",\"url\":\"https://scontent.xx.fbcdn.net/x.jpg\"}]', now()), ($1, NULL, 'staff', 'Dạ còn ạ', NULL, now())", [conv, `mid-${cust}-${pageId}`]);
      await db.query('INSERT INTO conversation_notes (conversation_id, body) VALUES ($1, $2)', [conv, `Khách ${name} hẹn chiều`]);
      // Hộp thư ghi lượt bot theo mã hội thoại trong bot; luồng Pancake cũ theo mã của nền tảng. Có cả hai để kiểm xoá đủ
      await db.query("INSERT INTO turns (page_id, conversation_id, source, customer_name, customer_message, route, outcome) VALUES ($1,$2,'inbox',$3,'Còn hàng không','ai','drafted'), ($1,$4,'inbox',$3,'Còn hàng không','ai','drafted')", [pageId, String(conv), name, ext]);
      // Tin có mã đơn và thẻ đơn hàng đệm từ sàn (có thể chứa thông tin người mua)
      const ext2 = (await db.one<{ external_id: string }>('SELECT external_id FROM pages WHERE id=$1', [pageId]))!.external_id;
      await db.query("UPDATE messages SET meta = jsonb_build_object('order_id', $2::text) WHERE conversation_id=$1 AND sender='customer'", [conv, `ORD${cust.replace(/\W/g, '')}${pageId}`]);
      await db.query("INSERT INTO bridge_cards (source, account, kind, card_id, data, fetched_at) VALUES ('shopee', $1, 'order', $2, '{}'::jsonb, now())", [ext2, `ORD${cust.replace(/\W/g, '')}${pageId}`]);
      await db.query("INSERT INTO events (dedupe_key, pancake_page_id, event_type, payload, status) VALUES ($1,$2,'inbox',$3::jsonb,'done')",
        [`meta:facebook:mid-${cust}-${pageId}`, pp, JSON.stringify({ conversationId: ext, customerId: cust, text: 'Còn hàng không', customerName: name })]);
      await db.query("INSERT INTO comment_rule_actions (page_id, comment_id, comment_at, customer_id, customer_name, status) VALUES ($1,$2, now(), $3, $4, 'sent')", [pageId, `cm-${cust}-${pageId}`, cust, name]);
      await db.query('INSERT INTO private_replies (comment_id, page_id) VALUES ($1,$2)', [`cm-${cust}-${pageId}`, pageId]);
      await db.query("INSERT INTO broadcast_recipients (broadcast_id, page_id, conversation_id, customer_key, customer_name, status) VALUES ($1,$2,$3,$4,$5,'sent')", [broadcastId, pageId, conv, cust, name]);
      await db.query("INSERT INTO channel_conv_map (page_id, external_key, conversation_id) VALUES ($1, $2, $3)", [pageId, `inbox:${cust}`, `pk-${cust}-${pageId}`]);
      return conv;
    }

    it('chỉ Quản trị; xoá mọi dữ liệu của khách trên các gian cùng nền tảng, khách khác và nền tảng khác giữ nguyên, nhật ký chỉ có mã', async () => {
      admin = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('qt','Quản trị','admin') RETURNING id"))!.id;
      agent = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('nv','Nhân viên','agent') RETURNING id"))!.id;
      const fb1 = await page('facebook', '300001');
      const fb2 = await page('facebook', '300002', APP2);
      const ig = await page('instagram', '300003');
      const bc = (await db.one<{ id: number }>("INSERT INTO broadcasts (text, page_ids, status) VALUES ('Tin', $1, 'running') RETURNING id", [[fb1, fb2]]))!.id;
      const a1 = await seedCustomer(fb1, 'cust-A', 'Lan', bc);
      const a2 = await seedCustomer(fb2, 'cust-A', 'Lan', bc);
      const aIg = await seedCustomer(ig, 'cust-A', 'Lan IG', bc); // cùng mã nhưng khác nền tảng: không phải cùng một khách
      const b1 = await seedCustomer(fb1, 'cust-B', 'Bình', bc);
      // Mẫu chấm điểm có câu trích từ hội thoại của khách A và B
      const run = (await db.one<{ id: number }>("INSERT INTO cs_score_runs (page_ids, period_from, period_to, status) VALUES ($1, current_date, current_date, 'done') RETURNING id", [[fb1]]))!.id;
      await db.query("INSERT INTO cs_scores (run_id, kind, label, detail) VALUES ($1, 'bot', 'Bot', $2::jsonb)",
        [run, JSON.stringify({ mau: [{ n: 1, conversation_id: String(a1), conv: String(a1), result: { score: 4, best_quote: 'Dạ còn ạ Lan' } }, { n: 2, conversation_id: String(b1), conv: String(b1), result: { score: 5, best_quote: 'Chào Bình' } }] })]);

      expect((await call(agent, 'agent')(a1)).status).toBe(403);
      expect(await db.one('SELECT 1 FROM conversations WHERE id=$1', [a1])).not.toBeNull();

      const res = await call(admin, 'admin')(a1);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, conversations: 2, messages: 4 });

      const count = async (sql: string, params: unknown[]) => Number((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params))!.n);
      // Khách A trên Facebook: không còn dòng nào
      expect(await count('conversations WHERE id = ANY($1::bigint[])', [[a1, a2]])).toBe(0);
      expect(await count('messages WHERE conversation_id = ANY($1::bigint[])', [[a1, a2]])).toBe(0);
      expect(await count('conversation_notes WHERE conversation_id = ANY($1::bigint[])', [[a1, a2]])).toBe(0);
      expect(await count('turns WHERE page_id = ANY($1::bigint[]) AND conversation_id = ANY($2::text[])', [[fb1, fb2], [String(a1), String(a2), 'm:cust-A']])).toBe(0);
      expect(await count('bridge_cards WHERE card_id = ANY($1::text[])', [[`ORDcustA${fb1}`, `ORDcustA${fb2}`]])).toBe(0);
      expect(await count("events WHERE payload->>'customerId' = 'cust-A' AND pancake_page_id = ANY($1::text[])", [['meta:300001', 'meta:300002']])).toBe(0);
      expect(await count("comment_rule_actions WHERE customer_id = 'cust-A' AND page_id = ANY($1::bigint[])", [[fb1, fb2]])).toBe(0);
      expect(await count("private_replies WHERE comment_id LIKE 'cm-cust-A-%' AND page_id = ANY($1::bigint[])", [[fb1, fb2]])).toBe(0);
      expect(await count("broadcast_recipients WHERE customer_key = 'cust-A' AND page_id = ANY($1::bigint[])", [[fb1, fb2]])).toBe(0);
      expect(await count("channel_conv_map WHERE external_key = 'inbox:cust-A' AND page_id = ANY($1::bigint[])", [[fb1, fb2]])).toBe(0);
      // Khách B và khách A trên Instagram còn nguyên
      for (const [conv, pg, cust] of [[b1, fb1, 'cust-B'], [aIg, ig, 'cust-A']] as const) {
        expect(await count('conversations WHERE id=$1', [conv])).toBe(1);
        expect(await count('messages WHERE conversation_id=$1', [conv])).toBe(2);
        expect(await count('conversation_notes WHERE conversation_id=$1', [conv])).toBe(1);
        expect(await count('turns WHERE page_id=$1 AND conversation_id = ANY($2::text[])', [pg, [String(conv), `m:${cust}`]])).toBe(2);
        expect(await count('bridge_cards WHERE card_id=$1', [`ORD${cust.replace(/\W/g, '')}${pg}`])).toBe(1);
        expect(await count("events WHERE payload->>'customerId'=$1 AND pancake_page_id=(SELECT pancake_page_id FROM pages WHERE id=$2)", [cust, pg])).toBe(1);
        expect(await count('comment_rule_actions WHERE page_id=$1 AND customer_id=$2', [pg, cust])).toBe(1);
        expect(await count('private_replies WHERE page_id=$1', [pg])).toBeGreaterThan(0);
        expect(await count('broadcast_recipients WHERE conversation_id=$1', [conv])).toBe(1);
        expect(await count('channel_conv_map WHERE page_id=$1 AND external_key=$2', [pg, `inbox:${cust}`])).toBe(1);
      }
      // Mẫu chấm điểm: bỏ câu trích của khách A, giữ của khách B
      const mau = (await db.one<{ mau: { conversation_id: string; result: unknown }[] }>("SELECT detail->'mau' AS mau FROM cs_scores WHERE run_id=$1", [run]))!.mau;
      expect(mau.map((m) => [m.conversation_id, m.result === null])).toEqual([[String(a1), true], [String(b1), false]]);
      // Nhật ký: chỉ mã và số đếm, không có tên, số điện thoại hay nội dung tin
      const log = (await db.one<{ action: string; entity_id: string; after: Record<string, unknown> }>("SELECT action, entity_id, after FROM audit_log WHERE action='CUSTOMER_DATA_ERASE'"))!;
      expect(log).toMatchObject({ entity_id: String(a1), after: { conversation_ids: [a1, a2].map(Number), page_ids: [fb1, fb2].map(Number) } });
      const raw = JSON.stringify(log.after);
      for (const t of ['Lan', '0901234567', 'Còn hàng', 'cust-A']) expect(raw).not.toContain(t);
      // Gọi lại trên hội thoại đã xoá: 404
      expect((await call(admin, 'admin')(a1)).status).toBe(404);
    });

    it('khách không có mã trên nền tảng: chỉ xoá hội thoại đang mở', async () => {
      const fb = await page('facebook', '400001');
      const mk = async (ext: string) =>
        (await db.one<{ id: number }>("INSERT INTO conversations (page_id, external_id, source, customer_name, last_message_at) VALUES ($1,$2,'inbox','Khách', now()) RETURNING id", [fb, ext]))!.id;
      const a = await mk('m:x1');
      const b = await mk('m:x2');
      const { eraseCustomerData } = await import('../../src/inbox/customer-erase.js');
      expect(await eraseCustomerData(a)).toMatchObject({ conversationIds: [a].map(Number) });
      expect(await db.one('SELECT 1 FROM conversations WHERE id=$1', [b])).not.toBeNull();
      expect(await eraseCustomerData(a)).toBeNull();
    });
  });
});
