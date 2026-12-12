// Đi qua các AI theo thứ tự đã đặt; lỗi thì sang AI kế tiếp. Ghi lại AI nào đã trả lời.
import { query } from '../../db/index.js';
import { decrypt } from '../crypto.js';
import { TOKEN_PRICES_USD_PER_M, VND_PER_USD } from '../../config.js';
import type { AiReply } from '../../shared/types.js';
import { createAnthropicProvider } from './anthropic.js';
import { createOpenAiCompatibleProvider } from './openai-compatible.js';
import { AllProvidersFailed, spentOf, type AiProvider, type GenerateInput, type GenerateResult, type Usage } from './types.js';

export interface ProviderRow {
  id: number;
  name: string;
  kind: 'anthropic' | 'openai_compatible';
  base_url: string | null;
  model: string;
  api_key_enc: string | null;
  position: number;
  enabled: boolean;
  monthly_budget_vnd: string | number | null;
}

/** Tiền VND của một lượt gọi theo bảng giá trong config. */
export function costVnd(model: string, u: Usage): number {
  // Tên có tiền tố của cổng (vd cc/claude-haiku-5-5) tính theo giá model gốc
  const p = TOKEN_PRICES_USD_PER_M[model] ?? TOKEN_PRICES_USD_PER_M[model.split('/').pop() ?? ''] ?? TOKEN_PRICES_USD_PER_M.default;
  const usd = (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead) / 1_000_000;
  return Math.round(usd * VND_PER_USD * 100) / 100;
}

/** Dựng provider từ một dòng DB. Khoá giải mã tại đây, không giữ lại. */
export function buildProvider(row: ProviderRow): AiProvider {
  const apiKey = row.api_key_enc ? decrypt(row.api_key_enc) : '';
  return row.kind === 'anthropic'
    ? createAnthropicProvider({ apiKey, model: row.model })
    : createOpenAiCompatibleProvider({ apiKey, baseUrl: row.base_url, model: row.model });
}

export async function loadEnabledProviders(): Promise<ProviderRow[]> {
  const rows = await query<ProviderRow>('SELECT id, name, kind, base_url, model, api_key_enc, position, enabled, monthly_budget_vnd FROM ai_providers WHERE enabled ORDER BY position, id');
  return rows.map((r) => ({ ...r, id: Number(r.id) })); // pg trả BIGINT dạng chuỗi
}

/** Provider đã vượt hạn mức tháng riêng của nó (nếu có đặt). */
async function overBudgetIds(): Promise<Set<number>> {
  const rows = await query<{ id: number }>(
    `SELECT p.id FROM ai_providers p
     JOIN usage_daily u ON u.ai_provider_id = p.id AND u.day >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
     WHERE p.monthly_budget_vnd IS NOT NULL
     GROUP BY p.id, p.monthly_budget_vnd HAVING SUM(u.cost_vnd) >= p.monthly_budget_vnd`,
  );
  return new Set(rows.map((r) => Number(r.id)));
}

export interface RouterResult<T = AiReply> extends GenerateResult<T> {
  provider: { id: number; name: string; kind: string; model: string };
  costVnd: number;
  attempts: { providerId: number; name: string; error: string }[];
}

export interface RouteOptions {
  /** Chỉ thử n AI đầu (học hằng tuần dùng 1) */
  maxProviders?: number;
  /** Ghi đè model theo loại (vd {anthropic:'claude-sonnet-5-5'}) */
  modelByKind?: Partial<Record<ProviderRow['kind'], string>>;
  /** Tiêm danh sách provider (test, eval). Mặc định đọc từ DB. */
  providers?: { row: ProviderRow; impl: AiProvider }[];
  /** Gọi sau mỗi lần thử HỎNG mà AI đã tốn token (sai mẫu JSON, bị cắt...), để ghi chi phí vào usage */
  onAttemptCost?: (c: { providerId: number; usage: Usage; costVnd: number }) => void | Promise<void>;
}

export async function generateWithFallback<T = AiReply>(input: GenerateInput<T>, opts: RouteOptions = {}): Promise<RouterResult<T>> {
  let list = opts.providers;
  if (!list) {
    const over = await overBudgetIds();
    const rows = (await loadEnabledProviders()).filter((r) => !over.has(r.id));
    list = rows.flatMap((row) => {
      try {
        return [{ row, impl: buildProvider(row) }];
      } catch {
        return []; // khoá hỏng: bỏ qua AI này
      }
    });
  }
  if (opts.maxProviders) list = list.slice(0, opts.maxProviders);

  const attempts: { providerId: number; name: string; error: string }[] = [];
  // Chỉ có một AI (không có AI dự phòng): thử lại AI đó một lần, lỗi chập chờn của cổng AI không làm hỏng cả lượt
  const tries = list.length === 1 ? 2 : 1;
  for (const { row, impl } of list.flatMap((p) => Array.from({ length: tries }, () => p))) {
    try {
      input.onAttempt?.();
      const modelOverride = input.modelOverride ?? opts.modelByKind?.[row.kind];
      const res = await impl.generate<T>({ ...input, modelOverride });
      return {
        ...res,
        provider: { id: row.id, name: row.name, kind: row.kind, model: res.model },
        costVnd: costVnd(res.model, res.usage),
        attempts,
      };
    } catch (e) {
      const spent = spentOf(e);
      if (spent && opts.onAttemptCost) {
        try {
          await opts.onAttemptCost({ providerId: row.id, usage: spent.usage, costVnd: costVnd(spent.model, spent.usage) });
        } catch {
          // ghi chi phí lỗi không được làm hỏng việc chuyển sang AI kế tiếp
        }
      }
      // Chỉ ghi tên lỗi và thông điệp ngắn; không ghi nội dung chat hay khoá
      attempts.push({ providerId: row.id, name: row.name, error: `${(e as Error).name}: ${(e as Error).message}`.slice(0, 200) });
    }
  }
  throw new AllProvidersFailed(attempts);
}
