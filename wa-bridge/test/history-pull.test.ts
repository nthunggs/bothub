// Kéo tin cũ của một người: chỉ giữ đúng người, chống trùng, trần số tin, hạn chờ, một lượt một lúc, giới hạn lượt mỗi giờ. Không có WhatsApp thật.
import type { WAMessage } from 'baileys';
import { describe, expect, it, vi } from 'vitest';
import { HistoryPuller, type PullIo } from '../src/history-pull.js';
import type { InboundEvent } from '../src/message-map.js';

const PN = '10000000001@s.whatsapp.net';
const LID = '99999999999@lid';
const msg = (id: string, ts: number, jid = PN, fromMe = false): WAMessage => ({ key: { remoteJid: jid, id, fromMe }, messageTimestamp: ts, message: { conversation: 'x' } }) as WAMessage;
const ev = (m: WAMessage): InboundEvent => ({ source: 'whatsapp_qr', account: 'wa_1', conversation_id: 'm:10000000001', message_id: m.key.id!, sender: m.key.fromMe ? 'shop_staff' : 'customer', text: 'x', attachments: [], created_at: Number(m.messageTimestamp), meta: { customer_id: null, customer_name: null, backfill: true } });

function make(opts: { jids?: string[]; replies: (WAMessage[] | null)[]; timeoutMs?: number; perHour?: number; now?: () => number }) {
  const emitted: InboundEvent[] = [];
  const requests: { jid: string; count: number; id: string; ts: number }[] = [];
  const logs: string[] = [];
  const queue = [...opts.replies];
  let puller!: HistoryPuller;
  const io: PullIo = {
    request: async (jid, count, a) => {
      requests.push({ jid, count, id: a.id, ts: a.tsMs });
      const next = queue.shift();
      if (next) setTimeout(() => puller.feed(next), 1);
    },
    jidsOf: async () => opts.jids ?? [PN],
    toEvents: async (ms) => ms.map(ev),
    emit: (e) => void emitted.push(...e),
    log: (e, d) => void logs.push(JSON.stringify({ e, d })),
    sleep: async () => undefined,
    ...(opts.now ? { now: opts.now } : {}),
  };
  puller = new HistoryPuller(io, { replyTimeoutMs: opts.timeoutMs ?? 40, perHour: opts.perHour ?? 5 });
  return { puller, emitted, requests, logs };
}

describe('kéo tin cũ của một người', () => {
  it('chỉ giữ tin của đúng người: tin người khác trong cùng gói bị bỏ', async () => {
    const t = make({ replies: [[msg('A1', 100), msg('B1', 101, '10000000002@s.whatsapp.net'), msg('A2', 102, PN, true), msg('G1', 103, '123-456@g.us')], []] });
    expect(t.puller.start('m:10000000001', null, 300)).toEqual({ ok: true });
    await t.puller.idle();
    expect(t.emitted.map((e) => e.message_id)).toEqual(['A1', 'A2']);
    expect(t.emitted.every((e) => e.meta.backfill === true)).toBe(true);
    expect(t.puller.current()).toMatchObject({ state: 'done', count: 2, oldest_at: 100, newest_at: 102, ended: 'exhausted' });
  });

  it('chống trùng: tin đã nhận ở lượt hỏi trước không báo lại; mốc tiếp theo là tin cũ nhất', async () => {
    const t = make({ replies: [[msg('A3', 300), msg('A2', 200)], [msg('A2', 200), msg('A1', 100)], []] });
    t.puller.start('m:10000000001', null, 300);
    await t.puller.idle();
    expect(t.emitted.map((e) => e.message_id)).toEqual(['A3', 'A2', 'A1']);
    expect(t.requests[1]).toMatchObject({ id: 'A2', ts: 200_000 });
    expect(t.requests[2]).toMatchObject({ id: 'A1', ts: 100_000 });
  });

  it('có mốc từ botHub thì hỏi từ mốc đó; mỗi lần hỏi tối đa 50 tin; dừng khi chạm trần', async () => {
    const big = Array.from({ length: 50 }, (_, i) => msg(`M${i}`, 1000 - i));
    const t = make({ replies: [big, big.map((m) => msg(`N${m.key.id}`, Number(m.messageTimestamp) - 100))] });
    t.puller.start('m:10000000001', { id: 'ANCHOR1', fromMe: true, tsMs: 5_000_000 }, 60);
    await t.puller.idle();
    expect(t.requests.map((r) => r.count)).toEqual([50, 10]);
    expect(t.requests[0]).toMatchObject({ id: 'ANCHOR1', ts: 5_000_000 });
    expect(t.puller.current()).toMatchObject({ count: 100, ended: 'cap' });
  });

  it('không mốc: dùng mốc giả tại thời điểm hiện tại; điện thoại im lặng thì báo no_reply sau hạn chờ', async () => {
    const t = make({ replies: [null], now: () => 1_800_000_000_000 });
    t.puller.start('m:10000000001', null, 300);
    await t.puller.idle();
    expect(t.requests[0]).toMatchObject({ ts: 1_800_000_000_000, count: 50 });
    expect(t.puller.current()).toMatchObject({ state: 'done', count: 0, ended: 'no_reply' });
  });

  it('điện thoại trả gói rỗng: báo empty (khác với không trả lời)', async () => {
    const t = make({ replies: [[]] });
    t.puller.start('m:10000000001', null, 300);
    await t.puller.idle();
    expect(t.puller.current()).toMatchObject({ count: 0, ended: 'empty' });
  });

  it('cuộc chat dưới mã ẩn danh: thử mã ẩn danh trước, không có thì thử số điện thoại; tin mang mã ẩn danh vẫn nhận', async () => {
    const t = make({ jids: [LID, PN], replies: [[], [msg('L1', 50, LID)], []] });
    t.puller.start('m:10000000001', null, 300);
    await t.puller.idle();
    expect(t.requests.map((r) => r.jid)).toEqual([LID, PN, PN]);
    expect(t.emitted.map((e) => e.message_id)).toEqual(['L1']);
  });

  it('một lúc chỉ một lượt; quá số lượt mỗi giờ thì từ chối; qua một giờ thì được lại', async () => {
    let now = 1_000_000;
    const t = make({ replies: [[], [], [], [], [], []], perHour: 2, now: () => now });
    expect(t.puller.start('m:10000000001', null, 10)).toEqual({ ok: true });
    expect(t.puller.start('m:10000000001', null, 10)).toEqual({ ok: false, error: 'busy' });
    await t.puller.idle();
    expect(t.puller.start('m:10000000001', null, 10)).toEqual({ ok: true });
    await t.puller.idle();
    expect(t.puller.start('m:10000000001', null, 10)).toEqual({ ok: false, error: 'rate_limited' });
    now += 3_600_001;
    expect(t.puller.start('m:10000000001', null, 10)).toEqual({ ok: true });
    await t.puller.idle();
  });

  it('lỗi khi hỏi: kết thúc error, không treo; log không chứa số hay mã hội thoại', async () => {
    const logs: string[] = [];
    const p = new HistoryPuller({ request: async () => { throw new Error('boom'); }, jidsOf: async () => [PN], toEvents: async () => [], emit: vi.fn(), log: (e, d) => void logs.push(JSON.stringify({ e, d })), sleep: async () => undefined }, { replyTimeoutMs: 20 });
    p.start('m:10000000001', null, 10);
    await p.idle();
    expect(p.current().ended).toBe('error');
    expect(logs.join('')).not.toMatch(/10000000001|99999999999/);
  });

  it('cắt theo ngày: tin cũ hơn mốc bị bỏ (không lưu) và dừng lặp ngay', async () => {
    const t = make({ replies: [[msg('N2', 5000), msg('N1', 4000), msg('OLD1', 2999), msg('OLD2', 100)], [msg('X', 10)]] });
    t.puller.start('m:10000000001', null, 300, 3_000_000);
    await t.puller.idle();
    expect(t.emitted.map((e) => e.message_id)).toEqual(['N2', 'N1']);
    expect(t.requests).toHaveLength(1);
    expect(t.puller.current()).toMatchObject({ count: 2, oldest_at: 4000, ended: 'since' });
  });

  it('cắt theo ngày: gói toàn tin cũ thì không lưu gì', async () => {
    const t = make({ replies: [[msg('OLD1', 100)]] });
    t.puller.start('m:10000000001', null, 300, 3_000_000);
    await t.puller.idle();
    expect(t.emitted).toEqual([]);
    expect(t.puller.current()).toMatchObject({ count: 0, ended: 'since' });
  });

  it('gói đến khi không có lượt kéo nào thì bỏ, không báo botHub', () => {
    const t = make({ replies: [] });
    t.puller.feed([msg('Z1', 1)]);
    expect(t.emitted).toEqual([]);
  });
});
