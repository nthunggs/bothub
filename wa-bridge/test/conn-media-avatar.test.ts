// Kết nối giả (không WhatsApp thật): ảnh khách gửi chỉ lưu tham chiếu, ảnh đại diện hỏi tối đa một lần mỗi ngày, ảnh nhân viên gửi được nhớ tham chiếu.
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthHandle } from '../src/auth-store.js';
import { AvatarLookup } from '../src/avatar.js';
import { Conn, type ConnDeps } from '../src/conn.js';
import { MediaVault } from '../src/media-cache.js';
import { SendLimiter, defaultLimiterOptions } from '../src/send-limiter.js';

const ACCOUNT = 'wa_84900000000';
const CUSTOMER = '84901234567@s.whatsapp.net';
let root = '';

const imageMsg = (id: string, fromMe = false, over: Record<string, unknown> = {}) => ({
  key: { remoteJid: CUSTOMER, id, fromMe },
  messageTimestamp: Math.floor(Date.now() / 1000),
  pushName: 'Khách',
  message: { imageMessage: { url: 'https://mmg.whatsapp.net/x', directPath: '/v/x', mimetype: 'image/jpeg', fileLength: 1000, mediaKey: new Uint8Array(32).fill(5), fileEncSha256: new Uint8Array([1]), fileSha256: new Uint8Array([2]), ...over } },
});
const textMsg = (id: string) => ({ key: { remoteJid: CUSTOMER, id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Khách', message: { conversation: 'hello' } });

function setup(profile: () => Promise<string | undefined>) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const sock = {
    ev: { on: (n: string, f: (e: unknown) => void) => { handlers[n] = f; } },
    user: { id: '84900000000:3@s.whatsapp.net' },
    end: vi.fn(),
    profilePictureUrl: vi.fn(profile),
    updateMediaMessage: vi.fn(),
    sendMessage: vi.fn(async (_jid: string, content: Record<string, unknown>) => ({
      key: { id: `3EB0${Math.random().toString(16).slice(2, 10).toUpperCase()}`, remoteJid: CUSTOMER, fromMe: true },
      message: 'image' in content ? { imageMessage: { url: 'https://mmg.whatsapp.net/y', directPath: '/v/y', mimetype: 'image/jpeg', fileLength: 4, mediaKey: new Uint8Array(32).fill(9) } } : { conversation: 'x' },
    })),
    signalRepository: { lidMapping: { getPNForLID: async () => null } },
  };
  const emitted: { events?: { message_id: string; customerAvatar?: string; attachments: unknown[]; text: string }[] }[] = [];
  let now = Date.now();
  const avatars = new AvatarLookup({ file: null, now: () => now, sleep: async () => undefined });
  const vault = new MediaVault({ refsDir: `${root}/refs`, viewDir: `${root}/view`, legacyDir: `${root}/legacy`, master: 'khoa-goc-thu-nghiem-0123456789' });
  const deps: ConnDeps = {
    vault, avatars, botUrl: 'http://bot:3410', emit: (p) => void emitted.push(p as never), log: () => undefined,
    makeSocket: (() => sock) as never, limiter: new SendLimiter({ ...defaultLimiterOptions(), sleep: async () => undefined }),
  };
  const auth = { state: {}, saveCreds: vi.fn(), bind: vi.fn(), flush: vi.fn(), destroy: vi.fn() } as unknown as AuthHandle;
  const conn = new Conn(deps, auth, ACCOUNT);
  conn.start();
  handlers['connection.update']!({ connection: 'open' });
  const upsert = async (...msgs: unknown[]): Promise<void> => {
    const before = emitted.length;
    handlers['messages.upsert']!({ messages: msgs, type: 'notify' });
    for (let i = 0; i < 100 && emitted.length < before + msgs.length; i++) await new Promise((r) => setTimeout(r, 5));
  };
  return { conn, sock, emitted, upsert, vault, advance: (ms: number) => { now += ms; } };
}

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'wa-conn-')); });
afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

describe('ảnh đại diện khách WhatsApp quét mã', () => {
  it('khách mới nhắn: hỏi ảnh một lần, gắn vào sự kiện; tin sau trong ngày không hỏi lại và không gắn lại', async () => {
    const t = setup(async () => 'https://pps.whatsapp.net/v/t61/a.jpg');
    await t.upsert(textMsg('MSG000001'));
    expect(t.emitted[0]!.events![0]!.customerAvatar).toBe('https://pps.whatsapp.net/v/t61/a.jpg');
    await t.upsert(textMsg('MSG000002'));
    expect(t.emitted[1]!.events![0]!.customerAvatar).toBeUndefined();
    expect(t.sock.profilePictureUrl).toHaveBeenCalledTimes(1);
    expect(t.sock.profilePictureUrl).toHaveBeenCalledWith(CUSTOMER, 'image', expect.any(Number));
  });
  it('khách tắt ảnh riêng tư (404): không có ảnh, nhớ cả ngày, không hỏi lại', async () => {
    const t = setup(async () => { throw Object.assign(new Error('item-not-found'), { output: { statusCode: 404 } }); });
    await t.upsert(textMsg('MSG000001'));
    await t.upsert(textMsg('MSG000002'));
    expect(t.emitted.every((e) => e.events![0]!.customerAvatar === undefined)).toBe(true);
    expect(t.sock.profilePictureUrl).toHaveBeenCalledTimes(1);
  });
  it('tin của chính mình (nhân viên gõ trên điện thoại) không hỏi ảnh', async () => {
    const t = setup(async () => 'https://pps.whatsapp.net/v/a.jpg');
    await t.upsert({ ...textMsg('MSG000003'), key: { remoteJid: CUSTOMER, id: 'MSG000003', fromMe: true } });
    expect(t.sock.profilePictureUrl).not.toHaveBeenCalled();
  });
  it('botHub xin làm mới: dùng kết quả đã nhớ trong ngày; qua ngày mới hỏi WhatsApp lại', async () => {
    const t = setup(async () => 'https://pps.whatsapp.net/v/a.jpg');
    await t.upsert(textMsg('MSG000001'));
    expect(await t.conn.avatarFor('m:84901234567')).toBe('https://pps.whatsapp.net/v/a.jpg');
    expect(t.sock.profilePictureUrl).toHaveBeenCalledTimes(1);
    t.advance(25 * 3600_000);
    await t.conn.avatarFor('m:84901234567');
    expect(t.sock.profilePictureUrl).toHaveBeenCalledTimes(2);
    expect(await t.conn.avatarFor('khong-hop-le')).toBeNull();
  });
});

describe('ảnh khách gửi: chỉ lưu tham chiếu, không tải về ngay', () => {
  it('tin ảnh vào: sự kiện giữ tệp đính kèm, ảnh chưa nằm trên đĩa, có tham chiếu để tải khi xem', async () => {
    const t = setup(async () => undefined);
    await t.upsert(imageMsg('IMG0000001'));
    const ev = t.emitted[0]!.events![0]!;
    expect(ev.attachments).toEqual([{ type: 'image', media_id: 'IMG0000001' }]);
    expect(readdirSync(`${root}/refs/${ACCOUNT}`)).toEqual(['IMG0000001.json']);
    expect(() => readdirSync(`${root}/view`)).toThrow();
    const dl = vi.fn(async () => Buffer.from([0xff, 0xd8, 0xff, 1]));
    expect(await t.vault.fetch(ACCOUNT, 'IMG0000001', dl)).toMatchObject({ ok: true });
  });
  it('ảnh thiếu khoá giải mã hoặc quá 10 MB: ghi "ảnh chưa tải được", không đính kèm', async () => {
    const t = setup(async () => undefined);
    await t.upsert(imageMsg('IMG0000002', false, { mediaKey: undefined }), imageMsg('IMG0000003', false, { fileLength: 11 * 1024 * 1024 }));
    for (const e of t.emitted) {
      expect(e.events![0]!.attachments).toEqual([]);
      expect(e.events![0]!.text).toBe('[Ảnh chưa tải được]');
    }
  });
});

describe('ảnh nhân viên gửi qua cầu nối', () => {
  it('gửi ảnh: trả mã ảnh theo thứ tự tệp và lưu tham chiếu; tệp không phải ảnh có mã null', async () => {
    const t = setup(async () => undefined);
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = Buffer.from('%PDF-1.4 x');
    vi.stubGlobal('fetch', vi.fn(async (u: string) => new Response(String(u).includes('a.jpg') ? bytes : pdf)));
    const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
    const r = await t.conn.send('m:84901234567', 'Dạ đây ạ', [
      { type: 'image', name: 'a.jpg', mime: 'image/jpeg', size: bytes.length, sha256: sha(bytes), url: 'http://bot:3410/files/a.jpg' },
      { type: 'file', name: 'b.pdf', mime: 'application/pdf', size: pdf.length, sha256: sha(pdf), url: 'http://bot:3410/files/b.pdf' },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.attachmentMediaIds).toHaveLength(2);
    expect(r.attachmentMediaIds[0]).toMatch(/^3EB0/);
    expect(r.attachmentMediaIds[1]).toBeNull();
    expect(readdirSync(`${root}/refs/${ACCOUNT}`)).toEqual([`${r.attachmentMediaIds[0]}.json`]);
    // chữ nằm làm chú thích của ảnh đầu, không gửi chữ riêng
    expect(t.sock.sendMessage.mock.calls.filter(([, c]) => 'text' in c)).toHaveLength(0);
  });
  it('gửi chữ thuần: không có mã ảnh', async () => {
    const t = setup(async () => undefined);
    const r = await t.conn.send('m:84901234567', 'xin chào', []);
    expect(r).toMatchObject({ ok: true, attachmentMediaIds: [] });
  });
});
