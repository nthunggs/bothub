import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BotClient } from '../src/bot-client.js';
import { downloadAttachment, parseOutAttachments, viaBotUrl } from '../src/out-attachments.js';
import { bridgeSecret, verify } from '../src/security.js';

const ORIGINS = ['https://bot.example.com'];
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const att = (over: Record<string, unknown> = {}) => ({ type: 'image', name: 'a.jpg', mime: 'image/jpeg', size: 3, sha256: sha(Buffer.from('abc')), url: 'https://bot.example.com/files/out/x?exp=1&sig=2', ...over });

describe('tệp đính kèm gửi đi', () => {
  it('nhận địa chỉ của botHub, từ chối địa chỉ lạ hoặc sai dạng', () => {
    expect(parseOutAttachments([att()], ORIGINS)).toHaveLength(1);
    expect(parseOutAttachments(undefined, ORIGINS)).toEqual([]);
    expect(parseOutAttachments([att({ url: 'https://evil.example.org/x' })], ORIGINS)).toBeNull();
    expect(parseOutAttachments([att({ sha256: 'zz' })], ORIGINS)).toBeNull();
    expect(parseOutAttachments(Array(6).fill(att()), ORIGINS)).toBeNull();
  });
  it('tải qua địa chỉ nội bộ và kiểm sha256', async () => {
    expect(viaBotUrl('https://bot.example.com/files/out/x?exp=1&sig=2', 'http://bot-cs-server:3410')).toBe('http://bot-cs-server:3410/files/out/x?exp=1&sig=2');
    const ok = await downloadAttachment(att() as never, 'http://bot-cs-server:3410', (async () => new Response(Buffer.from('abc'))) as never);
    expect(ok.ok).toBe(true);
    const bad = await downloadAttachment(att() as never, 'http://bot-cs-server:3410', (async () => new Response(Buffer.from('xyz'))) as never);
    expect(bad).toEqual({ ok: false, error: 'attachment_invalid' });
  });
});

describe('đẩy sự kiện về botHub', () => {
  it('ký đúng, thử lại khi botHub trả 5xx rồi gửi theo thứ tự', async () => {
    const secret = bridgeSecret('a-master-key-with-enough-length-0123456789');
    const seen: string[] = [];
    let calls = 0;
    const fetchFn = (async (_u: unknown, init: RequestInit) => {
      calls++;
      const h = init.headers as Record<string, string>;
      expect(verify(secret, h['X-Bot-Timestamp'], h['X-Bot-Signature'], init.body as string)).toBe(true);
      if (calls === 1) return new Response('x', { status: 503 });
      seen.push(init.body as string);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const c = new BotClient({ botUrl: 'http://bot', secret, fetchFn, sleep: async () => undefined, log: () => undefined });
    c.send({ n: 1 });
    c.send({ n: 2 });
    for (let i = 0; i < 50 && c.pending(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(seen).toEqual(['{"n":1}', '{"n":2}']);
  });
  it('4xx thì bỏ sự kiện, không thử lại mãi', async () => {
    const fetchFn = (async () => new Response('x', { status: 400 })) as typeof fetch;
    const c = new BotClient({ botUrl: 'http://bot', secret: 's', fetchFn, sleep: async () => undefined, log: () => undefined });
    c.send({ n: 1 });
    for (let i = 0; i < 50 && c.pending(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(c.pending()).toBe(0);
  });
});
