// Thử bot (bot cũ): AI phải thấy câu khách vừa gõ và các câu trước của cuộc thử.
import { describe, expect, it } from 'vitest';
import { tryContext } from '../src/server/try-context.js';
import { buildUserMessage } from '../src/worker/prompt.js';

const NOW = new Date('2026-12-05T18:30:00Z');

describe('tryContext', () => {
  it('câu đầu của cuộc thử: câu khách gõ nằm trong hội thoại đưa cho AI, bot tự giới thiệu', () => {
    const { context, isFirstBotMessage } = tryContext([], 'C muốn tư vấn giảm béo', NOW);
    expect(context.map((m) => [m.from, m.text])).toEqual([['customer', 'C muốn tư vấn giảm béo']]);
    expect(isFirstBotMessage).toBe(true);
    const prompt = buildUserMessage({ pageName: 'Gymplaza', platform: 'zalo_oa', source: 'inbox', now: NOW, isFirstBotMessage, context });
    expect(prompt).toContain('[Khách] C muốn tư vấn giảm béo');
  });
  it('các câu sau: giữ đúng thứ tự hội thoại, câu bot đã soạn là tin của page, không giới thiệu lại', () => {
    const { context, isFirstBotMessage } = tryContext(
      [{ from: 'customer', text: 'C muốn tư vấn giảm béo' }, { from: 'bot', text: 'Dạ chị cho em xin chiều cao và cân nặng ạ' }],
      'C cao 1m58 nặng 68kg', NOW,
    );
    expect(context.map((m) => m.from)).toEqual(['customer', 'page', 'customer']);
    expect(context.at(-1)!.text).toBe('C cao 1m58 nặng 68kg');
    expect(new Set(context.map((m) => m.id)).size).toBe(3);
    expect(isFirstBotMessage).toBe(false);
  });
});
