// Log của worker: chỉ id, mã, thời gian. Không bao giờ ghi nội dung chat, token, khoá.
import pino from 'pino';

export const logger = pino({ name: 'bot-cs-worker', level: process.env.LOG_LEVEL ?? 'info' });
