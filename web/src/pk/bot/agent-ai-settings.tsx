// Agent AI: kết nối AI, hạn mức tiền AI, gói đăng ký qua 9router, trợ lý soạn trả lời. Hiện ở Cài đặt › Agent AI (chỉ Quản trị).
// Các thẻ dùng chung khung của Cài đặt bot; ?phan= trên địa chỉ để cuộn tới một thẻ.
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../../api';
import { fmtVnd } from '../../lib';
import type { Bot, Provider } from '../../types';
import { AiProvidersCard, RouterCard } from './settings-ai';
import { BackgroundModelCard } from './settings-background-model';
import { AiAssistCard } from './settings-ai-assist';
import { BudgetCard, useMonthUsage, type SettingsLoad } from './settings-behavior';
import { SummaryStrip, useScrollToPart, type SummaryItem } from './settings-kit';

const useSettings = (): SettingsLoad => useApi<{ settings: Record<string, unknown> }>('/settings');

export function AgentAiSettings() {
  const [params, setParams] = useSearchParams();
  // Cuộn tới thẻ xong thì bỏ ?phan= để tải lại trang không cuộn lần nữa
  useScrollToPart(params.get('phan'), () => setParams({}, { replace: true }));
  const s = useSettings();
  const providers = useApi<{ providers: Provider[] }>('/ai-providers');
  const bots = useApi<{ bots: Bot[] }>('/bots');
  const usage = useMonthUsage();
  const items: SummaryItem[] = [];
  if (providers.data) {
    const all = providers.data.providers;
    const on = all.filter((p) => p.enabled).length;
    items.push({ id: 'ket-noi-ai', label: 'AI đang dùng', value: on ? `${on}/${all.length} AI, đầu danh sách ${all.find((p) => p.enabled)?.name ?? ''}` : 'Chưa dùng AI nào', tone: on ? 'ok' : 'bad' });
  }
  if (usage.data && s.data) {
    const budget = Number(s.data.settings.ai_budget_vnd ?? 0);
    const pct = budget > 0 ? Math.round((usage.data.costMonthVnd / budget) * 100) : null;
    items.push({ id: 'han-muc', label: 'Tiền AI tháng này', value: budget > 0 ? `${fmtVnd(usage.data.costMonthVnd)} / ${fmtVnd(budget)}` : 'Hạn mức 0 đ', tone: pct === null || pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok' });
  }
  if (s.data) {
    const assist = s.data.settings.ai_assist as { enabled?: boolean } | undefined;
    const on = assist?.enabled !== false;
    items.push({ id: 'tro-ly-soan', label: 'Trợ lý soạn trả lời', value: on ? 'Đang bật' : 'Đang tắt', tone: on ? 'ok' : 'idle' });
  }
  return (
    <div className="pk-bot-main pk-bs-tab pk-agent-ai">
      <SummaryStrip items={items} />
      <AiProvidersCard list={providers} />
      <BudgetCard s={s} usage={usage} />
      <BackgroundModelCard s={s} />
      <RouterCard s={s} />
      <AiAssistCard s={s} bots={bots} />
    </div>
  );
}
