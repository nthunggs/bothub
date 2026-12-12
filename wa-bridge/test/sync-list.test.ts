// Danh sách người được đồng bộ: chuẩn hoá số, trống = mọi người, lọc hai chiều ngay tại cầu nối, mã ẩn danh, còn sau khi khởi động lại, không rò số hay nội dung ra log.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthHandle } from '../src/auth-store.js';
import { AvatarLookup } from '../src/avatar.js';
import { Conn, type ConnDeps } from '../src/conn.js';
import { MediaVault } from '../src/media-cache.js';
import { SendLimiter, defaultLimiterOptions } from '../src/send-limiter.js';
import { normalizePhone, SyncList } from '../src/sync-list.js';

const MASTER = 'khoa-goc-thu-nghiem-0123456789';
const ACCOUNT = 'wa_84900000000';
const IN = '14155550101';
const OUT = '14155550102';
let root = '';
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'wa-sync-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('chuẩn hoá số', () => {
  it('chỉ giữ chữ số, bỏ + và 00 đầu; từ chối số ngắn, số bắt đầu bằng 0, chữ lạ', () => {
    expect(normalizePhone('+1 (415) 555-0101')).toBe(IN);
    expect(normalizePhone(`00${IN}`)).toBe(IN);
    expect(normalizePhone('0901234567')).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('abc')).toBeNull();
  });
});

describe('lưu danh sách', () => {
  it('trống = mọi người; có số = chỉ số đó; mã ẩn danh chưa đối chiếu thì ngoài danh sách', async () => {
    const l = new SyncList(root, MASTER);
    expect(l.allows(ACCOUNT, `m:${OUT}`)).toBe(true);
    await l.set(ACCOUNT, [`+${IN}`]);
    expect(l.allows(ACCOUNT, `m:${IN}`)).toBe(true);
    expect(l.allows(ACCOUNT, `m:${OUT}`)).toBe(false);
    expect(l.allows(ACCOUNT, 'm:123456789012@lid')).toBe(false);
    await l.set(ACCOUNT, []);
    expect(l.allows(ACCOUNT, `m:${OUT}`)).toBe(true);
  });

  it('còn nguyên sau khi khởi động lại, tệp mã hoá không lộ số', async () => {
    await new SyncList(root, MASTER).set(ACCOUNT, [IN]);
    const again = new SyncList(root, MASTER);
    await again.loadAll();
    expect(again.phones(ACCOUNT)).toEqual([IN]);
    const raw = readFileSync(path.join(root, readdirSync(root)[0]!), 'utf8');
    expect(raw).not.toContain(IN);
  });

  it('tệp hỏng: chặn hết tin của số đó và ghi log (không đồng bộ mọi người)', async () => {
    await new SyncList(root, MASTER).set(ACCOUNT, [IN]);
    const log = vi.fn();
    const l = new SyncList(root, 'khoa-khac-khoa-khac-0123456789', log);
    await l.loadAll();
    expect(log).toHaveBeenCalledWith('sync_list_corrupt');
    expect(l.allows(ACCOUNT, `m:${IN}`)).toBe(false);
    expect(l.phones(ACCOUNT)).toEqual([]);
  });
});

describe('lọc tại cầu nối', () => {
  function setup(list: SyncList, pn: (lid: string) => string | null = () => null) {
    const handlers: Record<string, (e: unknown) => void> = {};
    const sock = {
      ev: { on: (n: string, f: (e: unknown) => void) => { handlers[n] = f; } },
      user: { id: '84900000000:3@s.whatsapp.net' }, end: vi.fn(), updateMediaMessage: vi.fn(),
      profilePictureUrl: vi.fn(async () => 'https://pps.whatsapp.net/a.jpg'),
      signalRepository: { lidMapping: { getPNForLID: async (l: string) => pn(l) } },
    };
    const emitted: { events: { conversation_id: string; sender: string }[] }[] = [];
    const logs: string[] = [];
    const deps: ConnDeps = {
      vault: new MediaVault({ refsDir: `${root}/refs`, viewDir: `${root}/view`, legacyDir: `${root}/legacy`, master: MASTER }),
      avatars: new AvatarLookup({ file: null, now: () => Date.now(), sleep: async () => undefined }),
      botUrl: 'http://bot:3410', emit: (p) => void emitted.push(p as never), log: (e, d) => void logs.push(JSON.stringify({ e, d })),
      makeSocket: (() => sock) as never, limiter: new SendLimiter({ ...defaultLimiterOptions(), sleep: async () => undefined }), syncList: list,
    };
    const conn = new Conn(deps, { state: {}, saveCreds: vi.fn(), bind: vi.fn(), flush: vi.fn(), destroy: vi.fn() } as unknown as AuthHandle, ACCOUNT);
    conn.start();
    handlers['connection.update']!({ connection: 'open' });
    const upsert = async (type: 'notify' | 'append', ...msgs: unknown[]): Promise<void> => {
      handlers['messages.upsert']!({ messages: msgs, type });
      await new Promise((r) => setTimeout(r, 30));
    };
    return { sock, emitted, logs, upsert };
  }
  const m = (jid: string, id: string, fromMe = false) => ({ key: { remoteJid: jid, id, fromMe }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Bí mật', message: { conversation: 'noi dung rieng tu' } });

  it('có danh sách: nhận tin đến và tin chủ số gõ trên điện thoại của người trong danh sách; bỏ người ngoài, không hỏi ảnh đại diện, không log số hay nội dung', async () => {
    const list = new SyncList(root, MASTER);
    await list.set(ACCOUNT, [IN]);
    const t = setup(list);
    await t.upsert('notify', m(`${IN}@s.whatsapp.net`, 'IN0000001'), m(`${OUT}@s.whatsapp.net`, 'OUT000001'));
    await t.upsert('append', m(`${IN}@s.whatsapp.net`, 'IN0000002', true), m(`${OUT}@s.whatsapp.net`, 'OUT000002', true));
    expect(t.emitted.flatMap((e) => e.events.map((x) => `${x.conversation_id}:${x.sender}`))).toEqual([`m:${IN}:customer`, `m:${IN}:shop_staff`]);
    expect(t.sock.profilePictureUrl).toHaveBeenCalledTimes(1);
    expect(list.droppedCount(ACCOUNT)).toBe(2);
    expect(t.logs.join('\n')).not.toMatch(new RegExp(`${OUT}|noi dung rieng tu|Bí mật`));
  });

  it('mã ẩn danh: đối chiếu ra số trong danh sách thì nhận; không đối chiếu được thì bỏ và đếm', async () => {
    const list = new SyncList(root, MASTER);
    await list.set(ACCOUNT, [IN]);
    const t = setup(list, (lid) => (lid === '111111111111@lid' ? `${IN}@s.whatsapp.net` : null));
    await t.upsert('notify', m('111111111111@lid', 'LID000001'), m('222222222222@lid', 'LID000002'));
    expect(t.emitted.flatMap((e) => e.events.map((x) => x.conversation_id))).toEqual([`m:${IN}`]);
    expect(list.droppedCount(ACCOUNT)).toBe(1);
  });

  it('danh sách trống: nhận mọi người như cũ', async () => {
    const t = setup(new SyncList(root, MASTER));
    await t.upsert('notify', m(`${OUT}@s.whatsapp.net`, 'ANY000001'));
    expect(t.emitted).toHaveLength(1);
  });
});
