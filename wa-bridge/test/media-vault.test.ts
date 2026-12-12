import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_MAX_BYTES, MediaVault, REF_KEEP_MS, VIEW_KEEP_MS, messageFromRef, refFromMessage, type MediaRef } from '../src/media-cache.js';

const MASTER = 'khoa-goc-thu-nghiem-0123456789';
const ACC = 'wa_84901234567';
let root = '';
let t = 1_800_000_000_000;
const mk = () => new MediaVault({ refsDir: `${root}/refs`, viewDir: `${root}/view`, legacyDir: `${root}/legacy`, master: MASTER, now: () => t });
const ref = (over: Partial<MediaRef> = {}): MediaRef => ({
  jid: '84901234567@s.whatsapp.net', fromMe: false, mime: 'image/jpeg', length: 1000, url: 'https://mmg.whatsapp.net/x', directPath: '/v/x',
  mediaKey: Buffer.from('k'.repeat(32)).toString('base64'), fileEncSha256: 'AAAA', fileSha256: 'BBBB', mediaKeyTimestamp: 1, ...over,
});
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const files = (d: string): string[] => { try { return readdirSync(d); } catch { return []; } };

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'wa-vault-')); t = Date.now(); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('ảnh WhatsApp: tải và giải mã lúc xem, đệm vài giờ', () => {
  it('tham chiếu lưu mã hoá (không lộ khoá giải mã dạng chữ), không lưu ảnh', async () => {
    const v = mk();
    expect(await v.saveRef(ACC, 'MSG123456', ref())).toBe(true);
    const raw = (await import('node:fs')).readFileSync(path.join(root, 'refs', ACC, 'MSG123456.json'), 'utf8');
    expect(raw.startsWith('w1.')).toBe(true);
    expect(raw).not.toContain('mmg.whatsapp.net');
    expect(files(`${root}/view`)).toEqual([]);
  });
  it('xem lần đầu: tải theo tham chiếu rồi đệm; lần sau trong 3 giờ không tải lại; quá 3 giờ tải lại', async () => {
    const v = mk();
    await v.saveRef(ACC, 'MSG123456', ref());
    const dl = vi.fn(async () => JPG);
    expect(await v.fetch(ACC, 'MSG123456', dl)).toEqual({ ok: true, bytes: JPG, mime: 'image/jpeg', kind: 'image' });
    expect(await v.fetch(ACC, 'MSG123456', dl)).toMatchObject({ ok: true });
    expect(dl).toHaveBeenCalledTimes(1);
    expect(dl).toHaveBeenCalledWith('MSG123456', expect.objectContaining({ jid: '84901234567@s.whatsapp.net' }));
    t += VIEW_KEEP_MS + 60_000;
    // tệp đệm có mtime thật (giờ máy), nên giả lập hết hạn bằng đồng hồ của vault đã đủ: mtime cũ hơn now - 3h
    const old = new MediaVault({ refsDir: `${root}/refs`, viewDir: `${root}/view`, legacyDir: `${root}/legacy`, master: MASTER, now: () => t });
    await old.fetch(ACC, 'MSG123456', dl);
    expect(dl).toHaveBeenCalledTimes(2);
  });
  it('nhiều người mở cùng lúc chỉ tải một lần', async () => {
    const v = mk();
    await v.saveRef(ACC, 'MSG123456', ref());
    let release!: () => void;
    const dl = vi.fn(() => new Promise<Buffer>((r) => { release = () => r(JPG); }));
    const all = Promise.all([v.fetch(ACC, 'MSG123456', dl), v.fetch(ACC, 'MSG123456', dl), v.fetch(ACC, 'MSG123456', dl)]);
    await new Promise((r) => setTimeout(r, 30));
    release();
    expect((await all).every((r) => r.ok)).toBe(true);
    expect(dl).toHaveBeenCalledTimes(1);
  });
  it('không có tham chiếu: not_found; tải hỏng hoặc ảnh rỗng: download_failed và không đệm', async () => {
    const v = mk();
    expect(await v.fetch(ACC, 'KHONGCO123', async () => JPG)).toEqual({ ok: false, reason: 'not_found' });
    await v.saveRef(ACC, 'MSG123456', ref());
    expect(await v.fetch(ACC, 'MSG123456', async () => { throw new Error('410'); })).toEqual({ ok: false, reason: 'download_failed' });
    expect(await v.fetch(ACC, 'MSG123456', async () => Buffer.alloc(0))).toEqual({ ok: false, reason: 'download_failed' });
    expect(files(`${root}/view/${ACC}`)).toEqual([]);
  });
  it('ảnh khách gửi tải sẵn kiểu cũ vẫn xem được, không cần tải lại', async () => {
    mkdirSync(`${root}/legacy/${ACC}`, { recursive: true });
    writeFileSync(`${root}/legacy/${ACC}/OLDMSG123.jpg`, JPG);
    const dl = vi.fn(async () => JPG);
    expect(await mk().fetch(ACC, 'OLDMSG123', dl)).toMatchObject({ ok: true, mime: 'image/jpeg' });
    expect(dl).not.toHaveBeenCalled();
  });
  it('mã hoặc tài khoản sai dạng (đường dẫn lạ) bị từ chối', async () => {
    const v = mk();
    expect(await v.saveRef(ACC, '../x', ref())).toBe(false);
    expect(await v.saveRef('../wa_1', 'MSG123456', ref())).toBe(false);
    expect(await v.fetch('../wa_1', 'MSG123456', async () => JPG)).toEqual({ ok: false, reason: 'not_found' });
    expect(await v.saveRef(ACC, 'MSG123456', ref({ length: 11 * 1024 * 1024 }))).toBe(false);
  });
  it('quét dọn: ảnh đệm quá 3 giờ và tham chiếu quá 7 ngày bị xoá; đăng xuất xoá hết của tài khoản', async () => {
    const v = mk();
    await v.saveRef(ACC, 'MSG123456', ref());
    await v.saveRef(ACC, 'MSG999999', ref());
    await v.fetch(ACC, 'MSG123456', async () => JPG);
    const old = new Date(t - REF_KEEP_MS - 3600_000);
    utimesSync(`${root}/refs/${ACC}/MSG999999.json`, old, old);
    const oldView = new Date(t - VIEW_KEEP_MS - 3600_000);
    utimesSync(`${root}/view/${ACC}/MSG123456.jpg`, oldView, oldView);
    expect(await v.sweep()).toBe(2);
    expect(files(`${root}/refs/${ACC}`)).toEqual(['MSG123456.json']);
    await v.dropAccount(ACC);
    expect(files(`${root}/refs/${ACC}`)).toEqual([]);
  });
});

describe('tham chiếu từ tin Baileys', () => {
  const msg = (over: Record<string, unknown> = {}) => ({
    key: { remoteJid: '84901234567@s.whatsapp.net', id: 'MSG123456', fromMe: false },
    message: { imageMessage: { url: 'https://mmg.whatsapp.net/x', directPath: '/v/x', mimetype: 'image/png', fileLength: 2048, mediaKey: new Uint8Array(32).fill(7), fileEncSha256: new Uint8Array([1, 2]), fileSha256: new Uint8Array([3, 4]), ...over } },
  });
  it('rút tham chiếu rồi dựng lại tin có đủ khoá để tải', () => {
    const r = refFromMessage(msg() as never)!;
    expect(r.id).toBe('MSG123456');
    expect(r.ref).toMatchObject({ jid: '84901234567@s.whatsapp.net', fromMe: false, mime: 'image/png', length: 2048, directPath: '/v/x' });
    const back = messageFromRef(r.id, r.ref) as unknown as { key: { id: string }; message: { imageMessage: { mediaKey: Uint8Array; fileLength: number } } };
    expect(back.key.id).toBe('MSG123456');
    expect(Buffer.from(back.message.imageMessage.mediaKey).equals(Buffer.alloc(32, 7))).toBe(true);
    expect(back.message.imageMessage.fileLength).toBe(2048);
  });
  it('tin không có ảnh hoặc thiếu khoá giải mã: null; mime lạ đổi về jpeg', () => {
    expect(refFromMessage({ key: { remoteJid: 'a@s.whatsapp.net', id: 'X1234567' }, message: { conversation: 'hi' } } as never)).toBeNull();
    expect(refFromMessage(msg({ mediaKey: undefined }) as never)).toBeNull();
    expect(refFromMessage(msg({ mimetype: 'image/svg+xml' }) as never)!.ref.mime).toBe('image/jpeg');
  });
});

describe('tệp khách gửi (tài liệu, video, tin thoại): giữ 7 ngày từ giờ của tin', () => {
  const PDF = Buffer.from('%PDF-1.4 thu');
  const docRef = (over: Partial<MediaRef> = {}): MediaRef => ref({ kind: 'document', mime: 'application/pdf', fileName: 'bao-gia.pdf', length: 5000, ...over });

  it('tải theo tham chiếu, trả đúng loại, đệm .bin rồi lần sau không tải lại', async () => {
    const v = mk();
    expect(await v.saveRef(ACC, 'DOC1234567', docRef())).toBe(true);
    const dl = vi.fn(async () => PDF);
    expect(await v.fetch(ACC, 'DOC1234567', dl)).toEqual({ ok: true, bytes: PDF, mime: 'application/pdf', kind: 'document' });
    expect(files(`${root}/view/${ACC}`)).toEqual(['DOC1234567.bin']);
    expect(await v.fetch(ACC, 'DOC1234567', dl)).toMatchObject({ ok: true, mime: 'application/pdf', kind: 'document' });
    expect(dl).toHaveBeenCalledTimes(1);
  });
  it('trong hạn xem được, quá 7 ngày kể từ giờ của tin thì không xem được và bị quét xoá', async () => {
    const v = mk();
    const dl = vi.fn(async () => PDF);
    // tin gửi cách đây 6 ngày: còn xem được
    await v.saveRef(ACC, 'DOC6DAYS01', docRef(), t - 6 * 24 * 3600_000);
    expect(await v.fetch(ACC, 'DOC6DAYS01', dl)).toMatchObject({ ok: true });
    // tin cũ hơn 7 ngày: không ghi gì, không tải được
    expect(await v.saveRef(ACC, 'DOC8DAYS01', docRef(), t - 8 * 24 * 3600_000)).toBe(true);
    expect(files(`${root}/refs/${ACC}`)).toEqual(['DOC6DAYS01.json']);
    expect(await v.fetch(ACC, 'DOC8DAYS01', dl)).toEqual({ ok: false, reason: 'not_found' });
    // thời gian trôi qua 7 ngày: tham chiếu còn trên đĩa cũng không tải được nữa (kể cả bản đệm), rồi bị quét
    t += 2 * 24 * 3600_000;
    expect(await v.fetch(ACC, 'DOC6DAYS01', dl)).toEqual({ ok: false, reason: 'not_found' });
    expect(await v.sweep()).toBeGreaterThanOrEqual(1);
    expect(files(`${root}/refs/${ACC}`)).toEqual([]);
  });
  it('ảnh cũng theo hạn 7 ngày: tham chiếu 8 ngày không tải được; ảnh tải sẵn kiểu cũ quá 7 ngày thì không phát', async () => {
    const v = mk();
    await v.saveRef(ACC, 'IMG8DAYS01', ref(), t - 6 * 24 * 3600_000);
    t += 2 * 24 * 3600_000;
    expect(await v.fetch(ACC, 'IMG8DAYS01', async () => JPG)).toEqual({ ok: false, reason: 'not_found' });
    mkdirSync(`${root}/legacy/${ACC}`, { recursive: true });
    writeFileSync(`${root}/legacy/${ACC}/OLDIMG1234.jpg`, JPG);
    const old = new Date(t - 8 * 24 * 3600_000);
    utimesSync(`${root}/legacy/${ACC}/OLDIMG1234.jpg`, old, old);
    expect(await v.fetch(ACC, 'OLDIMG1234', async () => JPG)).toEqual({ ok: false, reason: 'not_found' });
  });
  it('giới hạn kích thước: tệp quá 50 MB không giữ tham chiếu; tải về lớn hơn giới hạn thì báo lỗi', async () => {
    const v = mk();
    expect(await v.saveRef(ACC, 'BIGDOC1234', docRef({ length: FILE_MAX_BYTES + 1 }))).toBe(false);
    expect(await v.saveRef(ACC, 'OKDOC12345', docRef({ length: FILE_MAX_BYTES }))).toBe(true);
    expect(await v.fetch(ACC, 'OKDOC12345', async () => Buffer.alloc(FILE_MAX_BYTES + 1))).toEqual({ ok: false, reason: 'download_failed' });
  });
  it('rút tham chiếu từ tin có tài liệu, video, tin thoại; dựng lại đúng loại tin; mime lạ thành octet-stream', () => {
    const key = { remoteJid: '84901234567@s.whatsapp.net', id: 'DOC1234567', fromMe: false };
    const body = { url: 'https://mmg.whatsapp.net/x', directPath: '/v/x', fileLength: 9, mediaKey: new Uint8Array(32).fill(7) };
    const doc = refFromMessage({ key, message: { documentMessage: { ...body, mimetype: 'application/pdf', fileName: '../a/báo giá.pdf' } } } as never)!;
    expect(doc.ref).toMatchObject({ kind: 'document', mime: 'application/pdf', fileName: 'báo giá.pdf' });
    expect(Object.keys((messageFromRef(doc.id, doc.ref) as unknown as { message: object }).message)).toEqual(['documentMessage']);
    const vid = refFromMessage({ key, message: { videoMessage: { ...body, mimetype: 'video/mp4' } } } as never)!;
    expect(vid.ref.kind).toBe('video');
    expect(Object.keys((messageFromRef(vid.id, vid.ref) as unknown as { message: object }).message)).toEqual(['videoMessage']);
    const aud = refFromMessage({ key, message: { audioMessage: { ...body, mimetype: 'audio/ogg; codecs=opus' } } } as never)!;
    expect(aud.ref).toMatchObject({ kind: 'audio', mime: 'audio/ogg' });
    expect(refFromMessage({ key, message: { documentMessage: { ...body, mimetype: '<script>' } } } as never)!.ref.mime).toBe('application/octet-stream');
  });
  it('quét dọn không theo liên kết ra ngoài thư mục gốc', async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), 'wa-outside-'));
    try {
      writeFileSync(path.join(outside, 'giu-lai.json'), 'x');
      const old = new Date(t - 30 * 24 * 3600_000);
      utimesSync(path.join(outside, 'giu-lai.json'), old, old);
      mkdirSync(`${root}/refs`, { recursive: true });
      (await import('node:fs')).symlinkSync(outside, `${root}/refs/wa_84900000000`);
      await mk().sweep();
      expect(files(outside)).toEqual(['giu-lai.json']);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
