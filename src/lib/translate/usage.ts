// Chi phí AI của việc dịch: cộng vào usage_daily như mọi lượt AI (hạn mức tháng tính chung) và ghi riêng theo ngày để xem dòng "Translator".
import { query } from '../../db/index.js';
import { upsertUsage } from '../../worker/repo.js';
import type { Usage } from '../ai-providers/types.js';

/** `counted` = lượt dịch thành công (tính một lượt gọi); lần thử hỏng vẫn tốn token nhưng không tính lượt */
export async function recordTranslateUsage(providerId: number, usage: Usage, costVnd: number, counted = true): Promise<void> {
  await upsertUsage(providerId, usage, costVnd, false);
  await query(
    `INSERT INTO usage_translate_daily (day, ai_provider_id, calls, input_tokens, output_tokens, cost_vnd)
     VALUES ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, $1, $2, $3, $4, $5)
     ON CONFLICT (day, ai_provider_id) DO UPDATE SET calls = usage_translate_daily.calls + EXCLUDED.calls,
       input_tokens = usage_translate_daily.input_tokens + EXCLUDED.input_tokens, output_tokens = usage_translate_daily.output_tokens + EXCLUDED.output_tokens,
       cost_vnd = usage_translate_daily.cost_vnd + EXCLUDED.cost_vnd`,
    [providerId, counted ? 1 : 0, usage.input, usage.output, costVnd],
  );
}

/** Tiền dịch của tháng này (giờ Việt Nam) */
export async function monthTranslateCostVnd(): Promise<number> {
  const r = await query<{ c: string | null }>("SELECT sum(cost_vnd)::text AS c FROM usage_translate_daily WHERE day >= date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date");
  return Math.round(Number(r[0]?.c ?? 0));
}
