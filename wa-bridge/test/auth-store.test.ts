import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listAccounts, openAuth, sessionPath } from '../src/auth-store.js';

const MASTER = 'a-master-key-with-enough-length-0123456789';
let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'wa-auth-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('kho phiên mã hoá', () => {
  it('phiên chưa gắn tài khoản không ghi gì ra đĩa', async () => {
    const a = await openAuth(dir, MASTER, null);
    await a.state.keys.set({ session: { x: new Uint8Array([1, 2, 3]) } });
    await a.flush();
    expect(await readdir(dir)).toEqual([]);
  });

  it('gắn tài khoản thì ghi tệp mã hoá quyền 600, không lộ nội dung, mở lại ra đúng khoá', async () => {
    const a = await openAuth(dir, MASTER, null);
    await a.state.keys.set({ session: { 'peer.1': new Uint8Array([9, 8, 7]) } });
    await a.bind('wa_84901234567');
    const file = sessionPath(dir, 'wa_84901234567');
    const raw = await readFile(file, 'utf8');
    expect(raw.startsWith('w1.')).toBe(true);
    expect(raw).not.toContain('peer.1');
    expect(raw).not.toContain('noiseKey');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await listAccounts(dir)).toEqual(['wa_84901234567']);

    const b = await openAuth(dir, MASTER, 'wa_84901234567');
    const got = await b.state.keys.get('session', ['peer.1']);
    expect(Buffer.from(got['peer.1'] as Uint8Array).equals(Buffer.from([9, 8, 7]))).toBe(true);
    expect(Buffer.isBuffer(b.state.creds.noiseKey.public) || b.state.creds.noiseKey.public instanceof Uint8Array).toBe(true);
  });

  it('khoá đặt null thì bị xoá; sai khoá gốc thì không mở được; tên tài khoản lạ bị từ chối', async () => {
    const a = await openAuth(dir, MASTER, null);
    await a.state.keys.set({ session: { k: new Uint8Array([1]) } });
    await a.state.keys.set({ session: { k: null } });
    expect(Object.keys(await a.state.keys.get('session', ['k']))).toEqual([]);
    await a.bind('wa_84901234567');
    await expect(openAuth(dir, 'another-master-key-0123456789abcdef', 'wa_84901234567')).rejects.toThrow();
    expect(() => sessionPath(dir, '../etc')).toThrow();
  });

  it('đăng xuất xoá tệp phiên', async () => {
    const a = await openAuth(dir, MASTER, null);
    await a.bind('wa_84901234567');
    await a.destroy();
    expect(await listAccounts(dir)).toEqual([]);
  });
});
