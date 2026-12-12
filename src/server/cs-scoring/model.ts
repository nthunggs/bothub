// Model cho việc AI chạy nền (chấm điểm CS tay và tự động, lý do không chốt). Quản trị đặt ở Cài đặt › Agent AI.
import { getSetting, one } from '../../db/index.js';
import type { RouteOptions } from '../../lib/ai-providers/router.js';
import { TOKEN_PRICES_USD_PER_M } from '../../config.js';

/** Model nhỏ nhất đủ chấm (Claude Haiku), chỉ áp cho nhà cung cấp loại anthropic. */
export const SCORING_MODEL = 'claude-haiku-5-5';
export const BACKGROUND_MODEL_KEY = 'background_model';

/** Tên model hoặc tên combo gửi cho nhà cung cấp loại openai_compatible; rỗng = dùng model của bot. */
export async function loadBackgroundModel(): Promise<string> {
  const v = await getSetting<unknown>(BACKGROUND_MODEL_KEY, '');
  return typeof v === 'string' ? v.trim() : '';
}

/** Ghi đè model theo loại nhà cung cấp cho lượt gọi chạy nền. */
export async function backgroundModelByKind(): Promise<NonNullable<RouteOptions['modelByKind']>> {
  const bg = await loadBackgroundModel();
  return { anthropic: SCORING_MODEL, ...(bg ? { openai_compatible: bg } : {}) };
}

/** Model sẽ chạy đầu tiên (nhà cung cấp AI đang bật đứng đầu) và bảng giá có model đó không. Chưa có nhà cung cấp thì giá mặc định. */
export async function scoringModelInfo(): Promise<{ model: string; priced: boolean }> {
  const p = await one<{ kind: string; model: string }>('SELECT kind, model FROM ai_providers WHERE enabled ORDER BY position, id LIMIT 1');
  if (!p) return { model: 'default', priced: false };
  const model = p.kind === 'anthropic' ? SCORING_MODEL : (await loadBackgroundModel()) || p.model;
  return { model, priced: model in TOKEN_PRICES_USD_PER_M || (model.split('/').pop() ?? '') in TOKEN_PRICES_USD_PER_M };
}

/** Mô hình dịch chất lượng cao (tên theo nhà cung cấp openai_compatible; 9router đặt Claude Sonnet 5.5 là cc/claude-sonnet-5-5). Quản trị đổi ở settings.translate_model. */
export const TRANSLATE_MODEL_KEY = 'translate_model';
export const DEFAULT_TRANSLATE_MODEL = 'cc/claude-sonnet-5-5';
/** Tên model Claude khi nhà cung cấp là loại anthropic */
export const TRANSLATE_MODEL_ANTHROPIC = 'claude-sonnet-5-5';

export async function loadTranslateModel(): Promise<string> {
  const v = await getSetting<unknown>(TRANSLATE_MODEL_KEY, DEFAULT_TRANSLATE_MODEL);
  return typeof v === 'string' && v.trim() ? v.trim() : DEFAULT_TRANSLATE_MODEL;
}

export async function translateModelByKind(): Promise<NonNullable<RouteOptions['modelByKind']>> {
  return { anthropic: TRANSLATE_MODEL_ANTHROPIC, openai_compatible: await loadTranslateModel() };
}
