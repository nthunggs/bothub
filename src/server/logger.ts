// Log JSON qua pino. Không ghi nội dung webhook, mật khẩu, khoá.
import pino from 'pino';

export const log = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: ['req.headers.cookie', 'password', 'api_key', 'page_token', 'user_token', 'price_config'],
});
