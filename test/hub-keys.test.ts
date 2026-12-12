// Bộ nhớ khoá công khai của hub: dùng tiếp khoá cũ khi hub tạm lỗi, gộp các lần tải đồng thời.
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { HubKeyStore, HubKeysError } from '../src/server/hub-ticket.js';

const jwk = (kid: string) => ({ ...(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as object), kid });
const H = 3_600_000;

describe('khoá của hub', () => {
  it('hub lỗi sau khi đã có khoá tốt: dùng khoá cũ tới 24 giờ, quá thì báo lỗi', async () => {
    let t = 1_000_000;
    const f = vi.fn().mockResolvedValueOnce([jwk('k1')]).mockRejectedValue(new Error('down'));
    const store = new HubKeyStore(f, () => t);
    expect((await store.current()).has('k1')).toBe(true);
    t += 2 * H; // quá hạn 1 giờ, hub lỗi
    expect((await store.current()).has('k1')).toBe(true);
    const calls = f.mock.calls.length;
    t += 1000; // vừa thử xong: không dội hub mỗi yêu cầu
    await store.current();
    expect(f.mock.calls.length).toBe(calls);
    t += 25 * H;
    await expect(store.current()).rejects.toBeInstanceOf(HubKeysError);
  });
  it('chưa có khoá nào mà hub lỗi thì báo lỗi ngay', async () => {
    const store = new HubKeyStore(async () => { throw new Error('down'); });
    await expect(store.current()).rejects.toBeInstanceOf(HubKeysError);
  });
  it('nhiều yêu cầu cùng lúc chỉ tải một lần', async () => {
    const f = vi.fn(async () => { await new Promise((r) => setTimeout(r, 10)); return [jwk('k1')]; });
    const store = new HubKeyStore(f);
    await Promise.all([store.current(), store.current(), store.current()]);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
