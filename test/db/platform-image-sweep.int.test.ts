// Việc dọn ảnh và tệp nhân viên gửi trên Postgres thật (bản tạm tự dựng): đổi sang địa chỉ của nền tảng rồi xoá tệp, chỉ với tin đã gửi thành công,
// giữ tệp dùng chung và tệp lỗi, xem trước không sửa gì, chạy lại không làm gì thêm, xin địa chỉ mới khi link Meta hết hạn. Chạy: npm run test:db
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv, AuthUser } from '../../src/server/auth-middleware.js';
import { HttpError } from '../../src/server/util.js';
import type { MessageAttachment, MessageAttachmentsResult } from '../../src/channels/meta/graph-conversation.js';
import type { SweepDeps } from '../../src/inbox/platform-image-sweep.js';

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

type Atts = { type: string; file_id?: string; url?: string; mid?: string; n?: number; name?: string }[] | null;
const SHOPEE = 'https://img.sp.mms.shopee.sg/sg-1/aaa';
const FB = (k: string, oe = '9f000000') => `https://scontent.xx.fbcdn.net/v/${k}.jpg?oe=${oe}`;

/** Tin nhân viên đã gửi: ghi tin + dòng tệp + tệp trên đĩa, lùi giờ để qua mốc 10 phút */
async function mkStaffMsg(conv: number, files: { name: string; data: Buffer }[], opts: { status?: string; ext?: string; urls?: (string | null)[]; mid?: string | null; extra?: string[]; ageMin?: number } = {}) {
  const { sniffFile, storeFile } = await import('../../src/inbox/attachments.js');
  const { insertOutgoing, markOutgoing, setAttachmentUrls } = await import('../../src/inbox/repo.js');
  const stored = [];
  for (const f of files) {
    const s = sniffFile(f.data, f.name);
    if (!s.ok) throw new Error(s.error);
    stored.push(await storeFile(f.data, s, f.name));
  }
  const id = (await insertOutgoing(conv, 'staff', '', `k-${++n}`, null, stored))!;
  await markOutgoing(id, (opts.status ?? 'sent') as 'sent', opts.mid === undefined ? `mid-${n}` : opts.mid, null, opts.extra ?? []);
  if (opts.urls) await setAttachmentUrls(id, opts.urls);
  await db.query("UPDATE messages SET at = now() - make_interval(mins => $2) WHERE id=$1", [id, opts.ageMin ?? 60]);
  return { id, stored };
}
const attsOf = async (id: number) => (await db.one<{ attachments: Atts }>('SELECT attachments FROM messages WHERE id=$1', [id]))!.attachments;
const rowsOf = async (id: number) => (await db.query<{ id: string }>('SELECT id FROM outgoing_attachments WHERE message_id=$1', [id])).length;
const onDisk = (rel: string) => existsSync(path.join(uploads, rel));
const imgs = (...urls: string[]): MessageAttachment[] => urls.map((url) => ({ kind: 'image', url, name: null }));
const att = (kind: 'image' | 'file', url: string | null, name: string | null = null): MessageAttachment => ({ kind, url, name });
const PDF_URL = 'https://cdn.fbsbx.com/v/t59.2708-21/bg.pdf?oe=9f000000';
const noSleep = async (): Promise<void> => undefined;

describe.skipIf(!bin)('dọn ảnh nhân viên gửi sang ảnh của nền tảng, trên Postgres thật', () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'botcs-pgimg-'));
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
    await db.query('TRUNCATE users, pages, conversations, messages, audit_log, outgoing_attachments, outgoing_message_ids, settings RESTART IDENTITY CASCADE');
    delete process.env.PLATFORM_IMAGE_SOURCES;
    n = 0;
  });

  it('Shopee: địa chỉ ghi lúc gửi nằm cạnh file_id; xem trước và nguồn chưa bật không sửa gì; bật rồi chạy thì đổi, xoá tệp, chạy lại không làm gì thêm', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    const conv = await mkConv(await mkPage('SP·A', 'shopee', 'shopee'), 'cs-1');
    const m = await mkStaffMsg(conv, [{ name: 'a.png', data: PNG }, { name: 'b.png', data: PNG }], { urls: [SHOPEE, null] });
    const before = await attsOf(m.id);
    expect(before![0]).toMatchObject({ type: 'image', file_id: m.stored[0]!.id, url: SHOPEE });
    expect(before![1]).not.toHaveProperty('url');

    // Chưa bật nguồn: chạy thật không đụng gì
    let r = await runPlatformImageSweep();
    expect(r.converted).toBe(0);
    expect(r.kept.nguon_chua_bat).toBe(2);
    expect(await rowsOf(m.id)).toBe(2);

    // Xem trước: có số liệu, không sửa gì dù nguồn chưa bật
    r = await runPlatformImageSweep({ dryRun: true });
    expect(r).toMatchObject({ dryRun: true, converted: 1, kept: { chua_co_dia_chi: 1 } });
    expect(r.bySource.shopee).toEqual({ converted: 1, kept: 1, files: { converted: 0, kept: 0 } });
    expect(await attsOf(m.id)).toEqual(before);
    expect(onDisk(m.stored[0]!.path)).toBe(true);

    process.env.PLATFORM_IMAGE_SOURCES = 'shopee';
    r = await runPlatformImageSweep();
    expect(r.converted).toBe(1);
    const after = await attsOf(m.id);
    expect(after![0]).toMatchObject({ type: 'image', url: SHOPEE, name: 'a.png' });
    expect(after![0]).not.toHaveProperty('file_id');
    expect(after![1]).toMatchObject({ file_id: m.stored[1]!.id }); // ảnh chưa có địa chỉ: giữ
    expect(await rowsOf(m.id)).toBe(1);
    expect(onDisk(m.stored[0]!.path)).toBe(false);
    expect(onDisk(m.stored[1]!.path)).toBe(true);

    const again = await runPlatformImageSweep();
    expect(again.converted).toBe(0);
    expect(await attsOf(m.id)).toEqual(after);
  });

  it('giữ nguyên: tin lỗi, không rõ kết quả, mới gửi dưới 10 phút, tệp không phải ảnh, tệp dùng chung, tệp mẫu', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'shopee';
    const conv = await mkConv(await mkPage('SP·A', 'shopee', 'shopee'), 'cs-1');
    const failed = await mkStaffMsg(conv, [{ name: 'a.png', data: PNG }], { status: 'failed', mid: null, urls: [SHOPEE] });
    const unknown = await mkStaffMsg(conv, [{ name: 'a.png', data: PNG }], { status: 'unknown', mid: null, urls: [SHOPEE] });
    const fresh = await mkStaffMsg(conv, [{ name: 'a.png', data: PNG }], { urls: [SHOPEE], ageMin: 3 });
    const pdf = await mkStaffMsg(conv, [{ name: 'bg.pdf', data: PDF }], {});
    // Tệp dùng chung của đợt gửi hàng loạt: dòng tệp mang mã riêng nhưng đường dẫn là tệp của broadcast_uploads
    const shared = await mkStaffMsg(conv, [{ name: 'a.png', data: PNG }], { urls: [SHOPEE] });
    await db.query("UPDATE outgoing_attachments SET storage_path = replace(storage_path, id::text, '11111111-2222-4333-8444-555555555555') WHERE message_id=$1", [shared.id]);
    for (const m of [failed, unknown, fresh, pdf, shared]) expect(await rowsOf(m.id)).toBe(1);

    const r = await runPlatformImageSweep();
    expect(r.converted).toBe(0);
    expect(r.kept).toMatchObject({ tep_dung_chung: 1 });
    for (const m of [failed, unknown, fresh, pdf, shared]) {
      expect(await rowsOf(m.id)).toBe(1);
      expect((await attsOf(m.id))![0]).toHaveProperty('file_id');
    }
    for (const m of [failed, unknown, fresh, pdf]) expect(onDisk(m.stored[0]!.path)).toBe(true);
  });

  it('Messenger: hỏi Meta theo mã tin, ghép ảnh theo thứ tự gửi, ghi mã tin và vị trí; chỉ đổi khi số ảnh khớp', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'facebook';
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const calls: string[] = [];
    const graph = (table: Record<string, MessageAttachmentsResult>): SweepDeps['graphAttachments'] => async (_acc, mid) => (calls.push(mid), table[mid] ?? { ok: false, reason: 'not_found' });
    // Hai ảnh gửi lẻ: mỗi ảnh một mã tin; ghép theo giờ tạo tin, không theo thứ tự bảng trả lời
    const ok = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }], { mid: 'mA', extra: ['mB'] });
    const r1 = await runPlatformImageSweep({}, {
      sleep: noSleep,
      graphAttachments: graph({
        mB: { ok: true, at: '2026-12-09T10:00:05.000Z', items: imgs(FB('b')) },
        mA: { ok: true, at: '2026-12-09T10:00:01.000Z', items: imgs(FB('a')) },
      }),
    });
    expect(r1).toMatchObject({ converted: 2, graphCalls: 2 });
    expect(calls).toEqual(['mA', 'mB']);
    const atts = (await attsOf(ok.id))!;
    expect(atts[0]).toMatchObject({ url: FB('a'), mid: 'mA', n: 0 });
    expect(atts[1]).toMatchObject({ url: FB('b'), mid: 'mB', n: 0 });
    expect(atts.every((a) => !('file_id' in a))).toBe(true);
    expect(await rowsOf(ok.id)).toBe(0);
    expect(onDisk(ok.stored[0]!.path) || onDisk(ok.stored[1]!.path)).toBe(false);

    // Nhóm ảnh: một mã tin chứa hai ảnh, ghi vị trí trong tin
    const group = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }], { mid: 'mG' });
    const r2 = await runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: graph({ mG: { ok: true, at: null, items: imgs(FB('g0'), FB('g1')) } }) });
    expect(r2.converted).toBe(2);
    expect((await attsOf(group.id))!.map((a) => [a.mid, a.n])).toEqual([['mG', 0], ['mG', 1]]);

    // Số ảnh Meta trả lệch số tệp: giữ tệp, đêm sau thử lại
    const off = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }], { mid: 'mX' });
    const r3 = await runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: graph({ mX: { ok: true, at: null, items: imgs(FB('x')) } }) });
    expect(r3).toMatchObject({ converted: 0, kept: { lech_so_anh: 2 } });
    expect(await rowsOf(off.id)).toBe(2);
    // Hai tin ảnh trùng giờ tạo: không biết thứ tự
    const tie = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }], { mid: 'mT1', extra: ['mT2'] });
    const r4 = await runPlatformImageSweep({}, {
      sleep: noSleep,
      graphAttachments: graph({ mT1: { ok: true, at: '2026-12-09T10:00:01.000Z', items: imgs(FB('t1')) }, mT2: { ok: true, at: '2026-12-09T10:00:01.000Z', items: imgs(FB('t2')) } }),
    });
    expect(r4.kept.khong_ro_thu_tu).toBe(2);
    // Meta lỗi, hoặc trả địa chỉ ngoài danh sách cho phép: giữ
    const bad = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }], { mid: 'mE' });
    const bad2 = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }], { mid: 'mF' });
    const r5 = await runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: graph({ mE: { ok: false, reason: 'graph_error' }, mF: { ok: true, at: null, items: imgs('https://evil.example/x.jpg') } }) });
    expect(r5.kept).toMatchObject({ loi_hoi_nen_tang: 1, dia_chi_khong_hop_le: 1 });
    for (const m of [off, tie, bad, bad2]) expect(await rowsOf(m.id)).toBeGreaterThan(0);
  });

  it('Messenger chạy xem trước: gọi Meta để đếm nhưng không sửa DB, không xoá tệp; hạn mức mỗi đêm và giãn giữa các lượt hỏi', async () => {
    const { runPlatformImageSweep, SWEEP_GRAPH_GAP_MS } = await import('../../src/inbox/platform-image-sweep.js');
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const a = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }], { mid: 'm1' });
    const b = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }], { mid: 'm2' });
    const gaps: number[] = [];
    const deps: SweepDeps = { sleep: async (ms) => void gaps.push(ms), graphAttachments: async (_a, mid) => ({ ok: true, at: null, items: imgs(FB(mid)) }) };
    const dry = await runPlatformImageSweep({ dryRun: true }, deps);
    expect(dry).toMatchObject({ dryRun: true, converted: 2, graphCalls: 2 });
    expect(dry.enabled).toEqual([]);
    expect(gaps).toEqual([SWEEP_GRAPH_GAP_MS]);
    for (const m of [a, b]) {
      expect(await rowsOf(m.id)).toBe(1);
      expect(onDisk(m.stored[0]!.path)).toBe(true);
    }
    process.env.PLATFORM_IMAGE_SOURCES = 'facebook';
    const limited = await runPlatformImageSweep({ limit: 1 }, deps);
    expect(limited.converted).toBe(1);
    expect(limited.kept.het_han_muc_dem).toBe(1);
  });

  it('lượt hằng ngày: chạy một lần mỗi ngày Việt Nam, chạy bù khi lên lại sau nửa đêm; bật nguồn giữa ngày thì chờ tới 00:00 kế tiếp mới xoá', async () => {
    const { runDailyPlatformImageSweep, SWEEP_LAST_RUN_KEY } = await import('../../src/inbox/platform-image-sweep.js');
    const conv = await mkConv(await mkPage('SP·A', 'shopee', 'shopee'), 'cs-1');
    const m = await mkStaffMsg(conv, [{ name: 'a.png', data: PNG }], { urls: [SHOPEE] });
    // Đồng hồ giả của các lượt dưới đây nằm trong quá khứ: lùi giờ tin để tin đủ tuổi dù chạy test vào ngày nào
    await db.query("UPDATE messages SET at = at - interval '30 days' WHERE id=$1", [m.id]);
    const at = (iso: string) => ({ now: () => Date.parse(iso) });
    expect(await runDailyPlatformImageSweep(at('2026-12-09T17:30:00Z'))).toBeNull(); // 00:30 ngày 10/12 giờ VN, chưa bật nguồn
    process.env.PLATFORM_IMAGE_SOURCES = 'shopee';
    expect(await runDailyPlatformImageSweep(at('2026-12-10T07:00:00Z'))).toBeNull(); // bật lúc 14:00 cùng ngày: chưa xoá gì
    expect((await attsOf(m.id))![0]!.file_id).toBeTruthy();
    const first = await runDailyPlatformImageSweep(at('2026-12-10T17:10:00Z')); // 00:10 ngày 11/12
    expect(first?.converted).toBe(1);
    expect((await db.getSetting<{ day: string }>(SWEEP_LAST_RUN_KEY, { day: '' })).day).toBe('2026-12-11');
    expect(await runDailyPlatformImageSweep(at('2026-12-11T05:00:00Z'))).toBeNull(); // cùng ngày VN: không chạy lại
    const next = await runDailyPlatformImageSweep(at('2026-12-12T02:00:00Z')); // server tắt qua nửa đêm, 09:00 ngày 12/12 lên lại: chạy bù
    expect(next).toMatchObject({ converted: 0 });
    expect((await db.getSetting<{ day: string }>(SWEEP_LAST_RUN_KEY, { day: '' })).day).toBe('2026-12-12');
  });

  it('công tắc trên giao diện thắng mặc định của máy chủ, kể cả khi tắt hết', async () => {
    const { enabledImageSources, SWEEP_SETTING_KEY } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'shopee,facebook';
    expect(await enabledImageSources()).toEqual(['shopee', 'facebook']);
    await db.setSetting(SWEEP_SETTING_KEY, { sources: ['facebook', 'nguon_la'] });
    expect(await enabledImageSources()).toEqual(['facebook']);
    await db.setSetting(SWEEP_SETTING_KEY, { sources: [] });
    expect(await enabledImageSources()).toEqual([]);
  });

  it('Zalo OA: hỏi lịch sử hội thoại qua cầu nối theo mã tin, mỗi hội thoại hỏi một lần; ghép nhiều ảnh theo giờ Zalo ghi; tin không còn trong lịch sử thì giữ', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    type Sent = import('../../src/channels/bridge/history.js').SentImagesResult;
    const ZL = (k: string) => `https://f20-zpc.zadn.vn/${k}.jpg`;
    const page = await mkPage('ZL·A', 'zalo', 'zalo_oa');
    const convA = await mkConv(page, 'zl-user-1');
    const convB = await mkConv(page, 'zl-user-2');
    const one = await mkStaffMsg(convA, [{ name: 'a.png', data: PNG }], { mid: 'z1' });
    // Hai ảnh trong một lần gửi: Zalo tạo hai tin (mã z2, z3); lịch sử trả z3 trước z2
    const two = await mkStaffMsg(convA, [{ name: 'b.png', data: PNG }, { name: 'c.png', data: PNG }], { mid: 'z2', extra: ['z3'] });
    const gone = await mkStaffMsg(convB, [{ name: 'd.png', data: PNG }], { mid: 'z9' });
    const asked: string[] = [];
    const sentImages = async (_a: string, conv: string): Promise<Sent> => {
      asked.push(conv);
      return conv === 'zl-user-1'
        ? { ok: true, items: [{ messageId: 'z3', at: 1200, images: [ZL('c')] }, { messageId: 'z1', at: 1000, images: [ZL('a')] }, { messageId: 'z2', at: 1100, images: [ZL('b')] }, { messageId: 'khac', at: 900, images: [ZL('x')] }] }
        : { ok: true, items: [{ messageId: 'tin-khac', at: 5, images: [ZL('y')] }] };
    };
    process.env.PLATFORM_IMAGE_SOURCES = 'zalo_oa';
    const preview = await runPlatformImageSweep({ dryRun: true }, { sentImages });
    expect(preview.bySource.zalo_oa).toMatchObject({ converted: 3, kept: 1 });
    expect((await attsOf(one.id))![0]!.file_id).toBeTruthy();
    asked.length = 0;
    const run = await runPlatformImageSweep({}, { sentImages });
    expect(run.converted).toBe(3);
    expect(run.kept).toEqual({ khong_thay_trong_lich_su: 1 });
    expect(asked.sort()).toEqual(['zl-user-1', 'zl-user-2']);
    expect(await attsOf(one.id)).toEqual([expect.objectContaining({ type: 'image', url: ZL('a'), mid: 'z1', n: 0 })]);
    expect((await attsOf(one.id))![0]).not.toHaveProperty('file_id');
    expect((await attsOf(two.id))!.map((e) => e.url)).toEqual([ZL('b'), ZL('c')]);
    expect((await attsOf(gone.id))![0]!.file_id).toBeTruthy();
    for (const f of [...one.stored, ...two.stored]) expect(onDisk(f.path)).toBe(false);
    expect(onDisk(gone.stored[0]!.path)).toBe(true);
  });

  it('Zalo OA: cầu nối lỗi, hai tin ảnh trùng giây, địa chỉ ngoài danh sách cho phép, thiếu một ảnh: giữ nguyên cả tin', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    type Sent = import('../../src/channels/bridge/history.js').SentImagesResult;
    const ZL = (k: string) => `https://f20-zpc.zadn.vn/${k}.jpg`;
    const page = await mkPage('ZL·A', 'zalo', 'zalo_oa');
    const mk = async (user: string, files: number, mid: string, extra: string[] = []) => mkStaffMsg(await mkConv(page, user), Array.from({ length: files }, (_, i) => ({ name: `${i}.png`, data: PNG })), { mid, extra });
    const err = await mk('u-loi', 1, 'e1');
    const tie = await mk('u-trung-giay', 2, 't1', ['t2']);
    const bad = await mk('u-dia-chi-la', 1, 'b1');
    const short = await mk('u-thieu', 2, 's1', ['s2']);
    const sentImages = async (_a: string, conv: string): Promise<Sent> => {
      if (conv === 'u-loi') return { ok: false, reason: 'bridge_error' };
      if (conv === 'u-trung-giay') return { ok: true, items: [{ messageId: 't1', at: 50, images: [ZL('1')] }, { messageId: 't2', at: 50, images: [ZL('2')] }] };
      if (conv === 'u-dia-chi-la') return { ok: true, items: [{ messageId: 'b1', at: 50, images: ['https://example.test/x.jpg'] }] };
      return { ok: true, items: [{ messageId: 's1', at: 50, images: [ZL('1')] }] };
    };
    process.env.PLATFORM_IMAGE_SOURCES = 'zalo_oa';
    const run = await runPlatformImageSweep({}, { sentImages });
    expect(run.converted).toBe(0);
    expect(run.kept).toEqual({ loi_hoi_nen_tang: 1, khong_ro_thu_tu: 2, dia_chi_khong_hop_le: 1, lech_so_anh: 2 });
    for (const m of [err, tie, bad, short]) for (const f of m.stored) expect(onDisk(f.path)).toBe(true);
  });

  it('cài đặt trên giao diện: Trưởng nhóm CS thấy nguồn đang có hiệu lực và lượt gần nhất; chỉ Quản trị đổi được; nguồn lạ bị từ chối', async () => {
    const { Hono } = await import('hono');
    const { settingRoutes } = await import('../../src/server/api/settings.js');
    const { HttpError } = await import('../../src/server/util.js');
    const { enabledImageSources, SWEEP_LAST_RUN_KEY } = await import('../../src/inbox/platform-image-sweep.js');
    const uid = (await db.one<{ id: number }>("INSERT INTO users (username, display_name, role) VALUES ('qt','Quản trị','admin') RETURNING id"))!.id;
    const call = async (role: string, method: string, body?: unknown) => {
      const app = new Hono();
      app.use('*', async (c, next) => { (c as unknown as { set: (k: string, v: unknown) => void }).set('user', { id: uid, role, scopes: [{ all: true, role, codes: [] }] }); await next(); });
      app.route('/', settingRoutes as never);
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status as 400) : c.json({ error: String(e) }, 500)));
      const res = await app.request('/', { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
      return { status: res.status, json: (await res.json()) as { settings?: Record<string, unknown>; error?: string } };
    };
    process.env.PLATFORM_IMAGE_SOURCES = 'shopee';
    await db.setSetting(SWEEP_LAST_RUN_KEY, { day: '2026-12-10', at: '2026-12-09T17:02:00.000Z', converted: 3, kept: { chua_co_dia_chi: 1 } });
    const seen = await call('lead', 'GET');
    expect(seen.json.settings!.platform_file_sweep).toEqual({ sources: ['shopee'] });
    expect(seen.json.settings![SWEEP_LAST_RUN_KEY]).toMatchObject({ converted: 3 });
    expect((await call('agent', 'GET')).json.settings).not.toHaveProperty('platform_file_sweep');
    expect((await call('lead', 'PUT', { platform_file_sweep: { sources: ['facebook'] } })).status).toBe(403);
    expect((await call('admin', 'PUT', { platform_file_sweep: { sources: ['nguon_la'] } })).status).toBe(400);
    expect((await call('admin', 'PUT', { [SWEEP_LAST_RUN_KEY]: { day: '' } })).status).toBe(400);
    const saved = await call('admin', 'PUT', { platform_file_sweep: { sources: ['facebook', 'shopee'] } });
    expect(saved.status).toBe(200);
    expect(await enabledImageSources()).toEqual(['shopee', 'facebook']);
    expect((await call('admin', 'PUT', { platform_file_sweep: { sources: [] } })).status).toBe(200);
    expect(await enabledImageSources()).toEqual([]);
    expect((await db.one<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE action='SETTINGS_UPDATE'"))!.n).toBe(2);
  });

  it('link Meta hết hạn: hỏi Meta theo mã tin, ghi địa chỉ mới; ảnh khách dùng mã tin của chính nó; hỏi hỏng thì chờ rồi mới hỏi lại', async () => {
    const { refreshMetaImageUrl, REFRESH_COOLDOWN_MS } = await import('../../src/inbox/media-refresh.js');
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    // Ảnh nhân viên đã chuyển: có mid và n
    const m = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }], { mid: 'mA' });
    await db.query(`UPDATE messages SET attachments = $2::jsonb WHERE id=$1`, [m.id, JSON.stringify([{ type: 'image', url: FB('old', '10000000'), mid: 'mG', n: 1 }])]);
    const asked: string[] = [];
    const graphAttachments = async (_a: string, mid: string): Promise<MessageAttachmentsResult> => (asked.push(mid), { ok: true, at: null, items: imgs(FB('g0'), FB('g1', 'ffff0000')) });
    const got = await refreshMetaImageUrl({ messageId: m.id, index: 0, attachments: (await attsOf(m.id))!, externalId: 'mA', account: 'acc-1' }, { graphAttachments });
    expect(got).toBe(FB('g1', 'ffff0000'));
    expect(asked).toEqual(['mG']);
    expect((await attsOf(m.id))![0]).toMatchObject({ url: FB('g1', 'ffff0000'), mid: 'mG', n: 1 });

    // Ảnh khách: mã tin là external_id của dòng, vị trí = số ảnh đứng trước
    const cust = (await db.one<{ id: number }>(
      "INSERT INTO messages (conversation_id, sender, text, attachments, external_id, at) VALUES ($1,'customer','',$2::jsonb,'mC', now()) RETURNING id",
      [conv, JSON.stringify([{ type: 'video', url: FB('v') }, { type: 'image', url: FB('c0', '10000000') }])],
    ))!.id;
    const asked2: string[] = [];
    const g2 = async (_a: string, mid: string): Promise<MessageAttachmentsResult> => (asked2.push(mid), { ok: true, at: null, items: imgs(FB('c-new')) });
    expect(await refreshMetaImageUrl({ messageId: cust, index: 1, attachments: (await attsOf(cust))!, externalId: 'mC', account: 'acc-1' }, { graphAttachments: g2 })).toBe(FB('c-new'));
    expect(asked2).toEqual(['mC']);
    expect((await attsOf(cust))![1]!.url).toBe(FB('c-new'));
    expect((await attsOf(cust))![0]!.url).toBe(FB('v'));

    // Không phải link fbcdn (Shopee, Zalo): không hỏi Meta
    const sp: Atts = [{ type: 'image', url: SHOPEE }];
    expect(await refreshMetaImageUrl({ messageId: cust, index: 0, attachments: sp as never, externalId: 'mC', account: 'acc-1' }, { graphAttachments: g2 })).toBeNull();
    // Meta không trả ảnh: null, và hỏi lại ngay thì bị chặn trong thời gian chờ
    const g3 = async (_a: string, mid: string): Promise<MessageAttachmentsResult> => (asked2.push(`3:${mid}`), { ok: false, reason: 'not_found' });
    const stale = (await db.one<{ id: number }>("INSERT INTO messages (conversation_id, sender, text, attachments, external_id, at) VALUES ($1,'customer','',$2::jsonb,'mD', now()) RETURNING id", [conv, JSON.stringify([{ type: 'image', url: FB('d', '10000000') }])]))!.id;
    const inp = { messageId: stale, index: 0, attachments: (await attsOf(stale))!, externalId: 'mD', account: 'acc-1' };
    let t = 1_000_000;
    expect(await refreshMetaImageUrl(inp, { graphAttachments: g3, now: () => t })).toBeNull();
    expect(await refreshMetaImageUrl(inp, { graphAttachments: g3, now: () => t + 1000 })).toBeNull();
    expect(asked2.filter((x) => x.startsWith('3:'))).toHaveLength(1);
    t += REFRESH_COOLDOWN_MS + 1;
    await refreshMetaImageUrl(inp, { graphAttachments: g3, now: () => t });
    expect(asked2.filter((x) => x.startsWith('3:'))).toHaveLength(2);
  });
  it('Messenger tin lẫn 2 ảnh + 1 pdf: ghép theo loại và thứ tự, pdf giữ tên, loại, cỡ và ghi mã tin, vị trí trong loại; ảnh và pdf cùng xoá khỏi đĩa', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'facebook';
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const m = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }, { name: 'bg.pdf', data: PDF }], { mid: 'mM' });
    const before = (await attsOf(m.id))!;
    const items = [att('image', FB('i0')), att('file', PDF_URL, 'bg.pdf'), att('image', FB('i1'))];
    const r = await runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: async () => ({ ok: true, at: null, items }) });
    expect(r).toMatchObject({ converted: 3, kept: {} });
    expect(r.bySource.facebook).toEqual({ converted: 3, kept: 0, files: { converted: 1, kept: 0 } });
    const after = (await attsOf(m.id))!;
    expect(after.map((a) => [a.url, a.mid, a.n])).toEqual([[FB('i0'), 'mM', 0], [FB('i1'), 'mM', 1], [PDF_URL, 'mM', 0]]);
    expect(after[2]).toMatchObject({ type: 'file', name: 'bg.pdf', mime: 'application/pdf', size: before[2] ? (before[2] as { size?: number }).size : undefined });
    expect(after.every((a) => !('file_id' in a))).toBe(true);
    expect(await rowsOf(m.id)).toBe(0);
    for (const f of m.stored) expect(onDisk(f.path)).toBe(false);
  });

  it('Messenger: ảnh đã đổi từ các đêm trước, còn lại pdf: pdf vẫn đổi được, vị trí n đếm trong số tệp không phải ảnh', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'facebook';
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const m = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }, { name: 'bg.pdf', data: PDF }], { mid: 'mM' });
    const a = (await attsOf(m.id))!.map((e, i) => (i < 2 ? { type: 'image', name: e.name, url: FB(`i${i}`), mid: 'mM', n: i } : e));
    await db.query('UPDATE messages SET attachments=$2::jsonb WHERE id=$1', [m.id, JSON.stringify(a)]);
    await db.query('DELETE FROM outgoing_attachments WHERE id = ANY($1::uuid[])', [[m.stored[0]!.id, m.stored[1]!.id]]);
    const r = await runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: async () => ({ ok: true, at: null, items: [att('image', FB('i0')), att('image', FB('i1')), att('file', PDF_URL, 'bg.pdf')] }) });
    expect(r.converted).toBe(1);
    expect((await attsOf(m.id))![2]).toMatchObject({ url: PDF_URL, mid: 'mM', n: 0 });
    expect(await rowsOf(m.id)).toBe(0);
  });

  it('Messenger: pdf mà Meta không trả file_url, hoặc địa chỉ ngoài danh sách: giữ cả tin, không xoá ảnh lẫn pdf', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'facebook';
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const m = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }, { name: '2.png', data: PNG }, { name: 'bg.pdf', data: PDF }], { mid: 'mM' });
    const before = await attsOf(m.id);
    const run = (file: MessageAttachment) =>
      runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: async () => ({ ok: true, at: null, items: [att('image', FB('i0')), att('image', FB('i1')), file] }) });
    expect((await run(att('file', null, 'bg.pdf'))).kept).toEqual({ chua_co_dia_chi: 3 });
    expect((await run(att('file', 'https://evil.example/bg.pdf', 'bg.pdf'))).kept).toEqual({ dia_chi_khong_hop_le: 3 });
    expect(await attsOf(m.id)).toEqual(before);
    expect(await rowsOf(m.id)).toBe(3);
    for (const f of m.stored) expect(onDisk(f.path)).toBe(true);
  });

  it('Messenger: khác loại thì không ghép: Meta chỉ trả ảnh cho tệp pdf thì giữ pdf; tin chỉ có ảnh vẫn đổi dù Meta trả thêm một tệp', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    process.env.PLATFORM_IMAGE_SOURCES = 'facebook';
    const conv = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const onlyPdf = await mkStaffMsg(conv, [{ name: 'bg.pdf', data: PDF }], { mid: 'mP' });
    const onlyImg = await mkStaffMsg(conv, [{ name: '1.png', data: PNG }], { mid: 'mI' });
    const graph: SweepDeps['graphAttachments'] = async (_a, mid) => ({ ok: true, at: null, items: mid === 'mP' ? [att('image', FB('x'))] : [att('image', FB('y')), att('file', PDF_URL)] });
    const r = await runPlatformImageSweep({}, { sleep: noSleep, graphAttachments: graph });
    expect(r.converted).toBe(1);
    expect(r.kept).toEqual({ lech_so_tep: 1 });
    expect(r.bySource.facebook).toEqual({ converted: 1, kept: 1, files: { converted: 0, kept: 1 } });
    expect(await rowsOf(onlyPdf.id)).toBe(1);
    expect((await attsOf(onlyPdf.id))![0]).toHaveProperty('file_id');
    expect(await rowsOf(onlyImg.id)).toBe(0);
  });

  it('chạy xem trước đếm cả tệp không phải ảnh mà không sửa gì; Shopee giữ tệp pdf', async () => {
    const { runPlatformImageSweep } = await import('../../src/inbox/platform-image-sweep.js');
    const fb = await mkConv(await mkPage('FB·A', 'meta', 'facebook'), 'm:psid-1');
    const sp = await mkConv(await mkPage('SP·A', 'shopee', 'shopee'), 'cs-1');
    const a = await mkStaffMsg(fb, [{ name: '1.png', data: PNG }, { name: 'bg.pdf', data: PDF }], { mid: 'mM' });
    const b = await mkStaffMsg(sp, [{ name: 'bg.pdf', data: PDF }], {});
    const beforeA = await attsOf(a.id);
    const r = await runPlatformImageSweep({ dryRun: true }, { sleep: noSleep, graphAttachments: async () => ({ ok: true, at: null, items: [att('file', PDF_URL, 'bg.pdf'), att('image', FB('i0'))] }) });
    expect(r.converted).toBe(2);
    expect(r.kept).toEqual({ tep_chua_ho_tro_nguon: 1 });
    expect(r.bySource.facebook).toEqual({ converted: 2, kept: 0, files: { converted: 1, kept: 0 } });
    expect(r.bySource.shopee).toEqual({ converted: 0, kept: 1, files: { converted: 0, kept: 1 } });
    expect(JSON.stringify(r)).not.toContain(PDF_URL);
    expect(await attsOf(a.id)).toEqual(beforeA);
    expect(await rowsOf(a.id)).toBe(2);
    expect(await rowsOf(b.id)).toBe(1);
    for (const f of [...a.stored, ...b.stored]) expect(onDisk(f.path)).toBe(true);
  });

  describe('mở tệp đã chuyển sang tệp của nền tảng', () => {
    const FRESH = 'https://cdn.fbsbx.com/v/t59.2708-21/bg.pdf?oe=ffff0000';
    const appFor = (id: number, codes: string[]): Hono<AppEnv> => {
      const user: AuthUser = { id, username: 'u', display_name: `u${id}`, role: 'lead', scopes: [{ role: 'lead', all: false, codes }] };
      const app = new Hono<AppEnv>();
      app.onError((e, c) => (e instanceof HttpError ? c.json({ error: e.message }, e.status) : c.json({ error: e.message }, 500)));
      app.use('*', async (c, next) => (c.set('user', user), next()));
      return app;
    };
    async function mkConverted(platform: string, channel: string, code: string, url = PDF_URL, extra: Record<string, unknown> = { mid: 'mM', n: 0 }) {
      const conv = await mkConv(await mkPage(code, channel, platform), 'm:psid-1');
      const id = (await db.one<{ id: number }>(
        "INSERT INTO messages (conversation_id, sender, text, attachments, external_id, at, send_status) VALUES ($1,'staff','',$2::jsonb,'mM', now() - interval '1 hour','sent') RETURNING id",
        [conv, JSON.stringify([{ type: 'file', name: 'bg.pdf', mime: 'application/pdf', size: 20, url, ...extra }])],
      ))!.id;
      return id;
    }
    const call = async (id: number, codes: string[], path = 'file') => {
      const { inboxRoutes } = await import('../../src/server/api/inbox.js');
      const app = appFor(await mkUser('u'), codes);
      app.route('/inbox', inboxRoutes);
      return app.request(`/inbox/${path}/${id}/0`);
    };

    it('hỏi Meta địa chỉ mới, ghi lại vào tin rồi trả 302; Meta lỗi hoặc đang chờ thì dùng địa chỉ đã lưu', async () => {
      const { resolveFileRedirect, refreshMetaFileUrl, REFRESH_COOLDOWN_MS } = await import('../../src/inbox/media-refresh.js');
      const id = await mkConverted('facebook', 'meta', 'FB·A');
      const inp = async () => ({ messageId: id, index: 0, attachments: (await attsOf(id))!, externalId: 'mM', account: 'acc-1' });
      const asked: string[] = [];
      const ok = async (_a: string, mid: string): Promise<MessageAttachmentsResult> => (asked.push(mid), { ok: true, at: null, items: [att('image', FB('z')), att('file', FRESH, 'bg.pdf')] });
      let t = 4_000_000_000_000;
      expect(await resolveFileRedirect(await inp(), { graphAttachments: ok, now: () => t })).toBe(FRESH);
      expect(asked).toEqual(['mM']);
      expect((await attsOf(id))![0]).toMatchObject({ url: FRESH, mid: 'mM', n: 0 });
      // Hỏi lại ngay: chặn trong thời gian chờ, dùng địa chỉ đã lưu
      expect(await resolveFileRedirect(await inp(), { graphAttachments: ok, now: () => t + 1000 })).toBe(FRESH);
      expect(asked).toHaveLength(1);
      // Meta lỗi: địa chỉ đã lưu còn hợp lệ thì dùng
      t += REFRESH_COOLDOWN_MS + 1;
      const bad = async (): Promise<MessageAttachmentsResult> => ({ ok: false, reason: 'graph_error' });
      expect(await resolveFileRedirect(await inp(), { graphAttachments: bad, now: () => t })).toBe(FRESH);
      // Meta trả địa chỉ ngoài danh sách: không ghi, dùng địa chỉ đã lưu
      t += REFRESH_COOLDOWN_MS + 1;
      const evil = async (): Promise<MessageAttachmentsResult> => ({ ok: true, at: null, items: [att('file', 'https://evil.example/x.pdf')] });
      expect(await refreshMetaFileUrl(await inp(), { graphAttachments: evil, now: () => t })).toBeNull();
      expect((await attsOf(id))![0]!.url).toBe(FRESH);
      // Phần tử không có mid/n (chưa phải tệp đổi từ máy chủ): không hỏi Meta
      expect(await refreshMetaFileUrl({ ...(await inp()), attachments: [{ type: 'file', url: PDF_URL }] }, { graphAttachments: ok, now: () => t + 1e9 })).toBeNull();
    });

    it('đường dẫn mở tệp: 302 sang địa chỉ nền tảng (Meta chưa cấu hình thì dùng địa chỉ đã lưu); địa chỉ không được phép, tệp còn trên máy chủ hoặc không phải Messenger thì 404', async () => {
      const id = await mkConverted('facebook', 'meta', 'FB·A');
      const r = await call(id, ['FB·A']);
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe(PDF_URL);
      expect(r.headers.get('cache-control')).toContain('no-store');
      await db.query('TRUNCATE messages RESTART IDENTITY CASCADE');
      expect((await call(await mkConverted('facebook', 'meta', 'FB·B', 'https://evil.example/bg.pdf'), ['FB·B'])).status).toBe(404);
      expect((await call(await mkConverted('facebook', 'meta', 'FB·C', PDF_URL, { file_id: '11111111-2222-4333-8444-555555555555' }), ['FB·C'])).status).toBe(404);
      expect((await call(await mkConverted('shopee', 'shopee', 'SP·A', 'https://img.sp.mms.shopee.sg/bg.pdf'), ['SP·A'])).status).toBe(404);
      expect((await call(999999, ['FB·A'])).status).toBe(404);
    });

    it('người không có quyền ở gian bị từ chối giống đường dẫn xem ảnh (404)', async () => {
      const id = await mkConverted('facebook', 'meta', 'FB·A');
      const file = await call(id, ['FB·KHAC']);
      const media = await call(id, ['FB·KHAC'], 'media');
      expect(file.status).toBe(404);
      expect(media.status).toBe(404);
      expect(await file.json()).toEqual({ error: 'Không thấy tệp' });
    });
  });
});
