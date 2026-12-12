// Translator: trạng thái cho giao diện và công tắc "Translate" theo tài khoản nhân viên (lưu ở users.translator_on).
// Cài đặt chung (công tắc tổng, mô hình, giọng văn) nằm ở /api/settings (khoá translator, chỉ Quản trị).
import { Hono } from 'hono';
import { z } from 'zod';
import { query } from '../../db/index.js';
import { loadTranslatorConfig, translatorState } from '../../lib/translate/translator.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, parseBody } from '../util.js';

export const translatorRoutes = new Hono<AppEnv>();

/** Công tắc tổng và lựa chọn của chính người đang đăng nhập (công tắc tổng tắt thì `on` luôn false) */
translatorRoutes.get('/state', async (c) => c.json(await translatorState(c.get('user').id)));

/** Bật hoặc tắt Translate cho riêng tài khoản này; dùng ở mọi gian, mọi hội thoại */
translatorRoutes.put('/me', async (c) => {
  const user = c.get('user');
  const { on } = await parseBody(c, z.object({ on: z.boolean() }));
  if (!(await loadTranslatorConfig()).enabled) throw new HttpError(409, 'Translator đang tắt ở Cài đặt, chưa bật được');
  await query('UPDATE users SET translator_on=$2 WHERE id=$1', [user.id, on]);
  return c.json({ enabled: true, on });
});
