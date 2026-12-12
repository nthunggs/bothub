// Vòng nhận sự kiện của worker: chỉ có đường hộp thư; loại khác còn sót trong hàng chờ bị đánh dấu bỏ qua kèm lý do, không làm vỡ vòng lặp.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { claim, skip, finish, fail, processInbox } = vi.hoisted(() => ({
  claim: vi.fn(),
  skip: vi.fn(async () => undefined),
  finish: vi.fn(async () => undefined),
  fail: vi.fn(async () => 'queued' as const),
  processInbox: vi.fn(),
}));

vi.mock('../src/worker/repo.js', async (orig) => ({
  ...(await orig<typeof import('../src/worker/repo.js')>()),
  claimNextEvent: claim,
  skipEvent: skip,
  finishEvent: finish,
  failEvent: fail,
}));
vi.mock('../src/inbox/responder.js', async (orig) => ({ ...(await orig<typeof import('../src/inbox/responder.js')>()), processInboxEvent: processInbox }));

import { tick } from '../src/worker/index.js';

const event = (type: string) => ({ id: 9, dedupe_key: 'k', pancake_page_id: 'p', event_type: type, payload: {}, attempts: 1 });

describe('tick của worker', () => {
  beforeEach(() => vi.clearAllMocks());

  it('hàng chờ trống: không làm gì', async () => {
    claim.mockResolvedValueOnce(null);
    expect(await tick()).toBe(false);
    expect(processInbox).not.toHaveBeenCalled();
  });

  it.each(['messaging', 'connect_status', 'conversation', 'lạ'])('sự kiện loại "%s" còn sót: bỏ qua kèm lý do, không xử lý, không đánh dấu lỗi', async (type) => {
    claim.mockResolvedValueOnce(event(type));
    expect(await tick()).toBe(true);
    expect(skip).toHaveBeenCalledWith(9, expect.stringContaining(type));
    expect(processInbox).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  });

  it('sự kiện hộp thư đi đường responder rồi đóng theo kết quả', async () => {
    claim.mockResolvedValueOnce(event('inbox'));
    processInbox.mockResolvedValueOnce({ status: 'done', route: 'ai', outcome: 'sent' });
    expect(await tick()).toBe(true);
    expect(processInbox).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(9, 'done');
    expect(skip).not.toHaveBeenCalled();
  });
});
