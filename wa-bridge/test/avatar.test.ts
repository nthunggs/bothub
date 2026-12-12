import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_GAP_MS, AVATAR_RETRY_MS, AVATAR_TTL_MS, AvatarLookup } from '../src/avatar.js';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const make = (file: string | null = null) => {
  let t = 1_800_000_000_000;
  const slept: number[] = [];
  const a = new AvatarLookup({ file, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
  return { a, slept, advance: (ms: number) => { t += ms; } };
};

describe('ảnh đại diện khách: tối đa một lần hỏi WhatsApp mỗi ngày', () => {
  it('lần đầu hỏi (fresh), các lần sau trong ngày dùng kết quả đã nhớ và không hỏi lại', async () => {
    const { a, advance } = make();
    const ask = vi.fn(async () => 'https://pps.whatsapp.net/v/a.jpg');
    expect(await a.lookup('k1', ask)).toEqual({ url: 'https://pps.whatsapp.net/v/a.jpg', fresh: true });
    expect(await a.lookup('k1', ask)).toEqual({ url: 'https://pps.whatsapp.net/v/a.jpg', fresh: false });
    advance(AVATAR_TTL_MS - 1000);
    await a.lookup('k1', ask);
    expect(ask).toHaveBeenCalledTimes(1);
    advance(2000);
    expect((await a.lookup('k1', ask)).fresh).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
  });
  it('khách tắt ảnh riêng tư (ask trả null): nhớ "không có" cả ngày, không hỏi lại', async () => {
    const { a } = make();
    const ask = vi.fn(async () => null);
    expect(await a.lookup('k', ask)).toEqual({ url: null, fresh: true });
    expect(await a.lookup('k', ask)).toEqual({ url: null, fresh: false });
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it('lỗi tạm: không báo fresh, giữ ảnh cũ, hỏi lại sau 10 phút chứ không phải sau một ngày', async () => {
    const { a, advance } = make();
    const ask = vi.fn(async () => { throw new Error('mạng'); });
    expect(await a.lookup('k', ask)).toEqual({ url: null, fresh: false });
    await a.lookup('k', ask);
    expect(ask).toHaveBeenCalledTimes(1);
    advance(AVATAR_RETRY_MS + 1000);
    await a.lookup('k', async () => 'https://pps.whatsapp.net/v/b.jpg');
    expect(a.peek('k')).toBe('https://pps.whatsapp.net/v/b.jpg');
  });
  it('nhiều khách mới cùng lúc: hỏi lần lượt, cách nhau ít nhất AVATAR_GAP_MS; cùng một khách hỏi đồng thời chỉ một lần', async () => {
    const { a, slept } = make();
    const ask = vi.fn(async () => 'https://pps.whatsapp.net/v/x.jpg');
    await Promise.all([a.lookup('a', ask), a.lookup('b', ask), a.lookup('c', ask), a.lookup('a', ask)]);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(slept.length).toBe(2);
    expect(slept.every((s) => s > 0 && s <= AVATAR_GAP_MS)).toBe(true);
  });
  it('nhớ trên đĩa: khởi động lại không hỏi lại trong ngày', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wa-avatar-'));
    dirs.push(dir);
    const file = path.join(dir, 'a.json');
    const first = make(file);
    await first.a.lookup('k', async () => 'https://pps.whatsapp.net/v/a.jpg');
    await first.a.save();
    const ask = vi.fn(async () => 'https://pps.whatsapp.net/v/other.jpg');
    const second = new AvatarLookup({ file, now: () => Date.now() });
    // tệp được ghi theo giờ giả của first; dùng đồng hồ thật nên giờ giả (2027) còn "ở tương lai" => coi như còn hạn
    await second.load();
    expect((await second.lookup('k', ask)).url).toBe('https://pps.whatsapp.net/v/a.jpg');
    expect(ask).not.toHaveBeenCalled();
  });
  it('tệp nhớ hỏng: bắt đầu trống, không ném lỗi', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wa-avatar-'));
    dirs.push(dir);
    const file = path.join(dir, 'bad.json');
    (await import('node:fs')).writeFileSync(file, '{không phải json');
    const a = new AvatarLookup({ file });
    await expect(a.load()).resolves.toBeUndefined();
    expect(a.peek('k')).toBeNull();
  });
});
