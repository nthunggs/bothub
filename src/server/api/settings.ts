// Cài đặt toàn cục: chỉ các khoá trong danh sách cho phép.
import { Hono } from 'hono';
import { z } from 'zod';
import { query, setSetting } from '../../db/index.js';
import { audit } from '../audit.js';
import { hasRole } from '../access.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, parseBody } from '../util.js';
import { translatorSchema } from '../../lib/translate/translator.js';
import { AiAssistSettingsSchema } from '../../inbox/ai-assist.js';
import { ProductFactsSettingsSchema } from '../../inbox/order-bot/facts-source.js';
import { envImageSources, SWEEP_LAST_RUN_KEY, SWEEP_SETTING_KEY, SWEEP_SOURCES } from '../../inbox/platform-image-sweep.js';

export const settingRoutes = new Hono<AppEnv>();

const SCHEMAS: Record<string, z.ZodTypeAny> = {
  global_kill: z.boolean(), // nút "Tạm dừng toàn bộ": dừng mọi gian
  retention_days: z.number().int().min(7).max(3650),
  ai_budget_vnd: z.number().int().min(0).max(1_000_000_000),
  context_messages: z.number().int().min(5).max(10),
  read_platform_cards: z.boolean(), // bot đọc thẻ sản phẩm, thẻ đơn của sàn khi trả lời khách (mặc định tắt)
  read_shared_product_cards: z.boolean(), // bot trả lời khi khách Messenger/Instagram chỉ gửi thẻ sản phẩm, không kèm chữ (mặc định tắt)
  inbox_wait_minutes: z.number().int().min(1).max(1440), // hội thoại chờ nhân viên quá số phút này thì báo đỏ; báo Lark nếu bật ở Cảnh báo Lark
  product_facts: ProductFactsSettingsSchema, // thành phần, hướng dẫn sử dụng từ mô tả sản phẩm: bot có dùng không và cửa hàng nguồn
  // ảnh, tệp nhân viên gửi: nguồn nào được đổi sang bản của nền tảng lúc 00:00 rồi xoá khỏi máy chủ
  [SWEEP_SETTING_KEY]: z.object({ sources: z.array(z.enum(SWEEP_SOURCES as [string, ...string[]])).max(SWEEP_SOURCES.length) }).strict(),
  ai_assist: AiAssistSettingsSchema, // trợ lý soạn trả lời cho nhân viên (nút AI soạn trong khung chat)
  background_model: z.string().trim().max(120), // model hoặc combo cho việc AI chạy nền (chấm điểm CS, lý do không chốt); rỗng = model của bot
  translator: translatorSchema, // Translator: công tắc tổng, mô hình, giọng văn, bot trả lời theo ngôn ngữ của khách
  router_url: z.union([z.literal(''), z.string().url().max(300).refine((u) => /^https?:\/\//.test(u), 'Địa chỉ phải bắt đầu bằng http hoặc https')]),
};
const KEYS = Object.keys(SCHEMAS);
/** Quản lý chỉ bật/tắt được nút dừng khẩn; mọi cài đặt khác của Quản trị. */
const MANAGER_KEYS = ['global_kill'];
/** Công tắc tổng và ba tên thẻ hội thoại đã ngừng dùng: tab cũ còn gửi thì bỏ qua, không lưu, không báo lỗi. */
const IGNORED_KEYS = ['global_paused', 'handoff_tag', 'draft_tag', 'unanswered_tag'];

async function readAll(keys: string[] = KEYS): Promise<Record<string, unknown>> {
  const rows = await query<{ key: string; value: unknown }>('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [keys]);
  const out: Record<string, unknown> = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

/**
 * Bản cho giao diện của Trưởng nhóm CS trở lên: thêm giá trị đang có hiệu lực của việc dọn tệp khi chưa ai lưu (mặc định của máy chủ)
 * và kết quả lượt dọn gần nhất (chỉ đọc, chỉ có số đếm).
 */
async function readForUi(): Promise<Record<string, unknown>> {
  const out = await readAll([...KEYS, SWEEP_LAST_RUN_KEY]);
  out[SWEEP_SETTING_KEY] ??= { sources: envImageSources() };
  return out;
}

// Chăm sóc khách chỉ thấy trạng thái tạm dừng để biết bot đang nghỉ; phần còn lại từ Trưởng nhóm CS
settingRoutes.get('/', async (c) => c.json({ settings: hasRole(c.get('user'), 'lead') ? await readForUi() : await readAll(MANAGER_KEYS) }));

settingRoutes.put('/', async (c) => {
  const user = c.get('user');
  const body = Object.fromEntries(Object.entries(await parseBody(c, z.record(z.string(), z.unknown()))).filter(([k]) => !IGNORED_KEYS.includes(k)));
  if (!hasRole(user, 'admin')) {
    if (!hasRole(user, 'manager') || Object.keys(body).some((k) => !MANAGER_KEYS.includes(k))) throw new HttpError(403, 'Chỉ Quản trị đổi được cài đặt');
  }
  const before = await readAll();
  const changes: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    const schema = SCHEMAS[k];
    if (!schema) throw new HttpError(400, `Không có mục cài đặt "${k}"`);
    const res = schema.safeParse(v);
    if (!res.success) throw new HttpError(400, `${k}: ${res.error.issues[0]?.message ?? 'giá trị không hợp lệ'}`);
    changes[k] = res.data;
  }
  const beforeChanged: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(changes)) {
    if (JSON.stringify(before[k]) === JSON.stringify(v)) {
      delete changes[k];
      continue;
    }
    beforeChanged[k] = before[k] ?? null;
    await setSetting(k, v);
  }
  if (Object.keys(changes).length) await audit(c.get('user').id, 'SETTINGS_UPDATE', 'settings', null, beforeChanged, changes);
  return c.json({ ok: true, settings: hasRole(user, 'lead') ? await readForUi() : await readAll(MANAGER_KEYS) });
});
