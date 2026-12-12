// Thử bot (bot cũ): dựng hội thoại đưa cho AI từ các câu đã thử và câu khách vừa gõ, giống hội thoại thật trong hộp thư.
import type { ChatMessage } from '../shared/types.js';

export interface TryHistoryItem {
  from: 'customer' | 'bot';
  text: string;
}

/**
 * Câu khách vừa gõ luôn là tin cuối của hội thoại. Trước đây bot cũ chạy thử với hội thoại rỗng nên AI không thấy câu hỏi và trả lời chung chung.
 * Bot đã nhắn trong cuộc thử thì không giới thiệu lại.
 */
export function tryContext(history: TryHistoryItem[], text: string, now: Date, attachments = 0): { context: ChatMessage[]; isFirstBotMessage: boolean } {
  const at = now.toISOString();
  const context: ChatMessage[] = [
    ...history.map((h, i): ChatMessage => ({ id: `try-${i}`, from: h.from === 'bot' ? 'page' : 'customer', text: h.text, at })),
    { id: `try-${history.length}`, from: 'customer', text, at, ...(attachments ? { attachments } : {}) },
  ];
  return { context, isFirstBotMessage: !history.some((h) => h.from === 'bot') };
}
