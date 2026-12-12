// Cài đặt bot (chỉ Quản trị), ba tab theo việc cần làm (phần AI nằm ở Cài đặt › Agent AI):
//  - Bot: bot và nguồn giá, đọc hội thoại, thành phần và hướng dẫn sử dụng.
//  - Cảnh báo và báo cáo: khách chờ nhân viên, cảnh báo Lark, lý do không chốt, Dashboard Ads.
//  - Nhật ký thao tác.
// Mỗi tab có dải tình trạng ở đầu, mỗi thẻ lưu riêng. Tab nhớ trên địa chỉ (?muc=), thẻ cần cuộn tới (?phan=); mã tab cũ tự đổi sang tab mới.
import { Tabs } from 'antd';
import { BellRinging, ClockCounterClockwise, Robot } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useApi } from '../../api';
import type { Bot } from '../../types';
import { BotHead } from './bot-kit';
import { AuditCard } from './settings-audit';
import { ReadKeepCard, WaitCard, type SettingsLoad } from './settings-behavior';
import { BotsCard } from './settings-bots';
import { ProductFactsCard } from './settings-product-facts';
import { CloseReasonsCards, useCloseReasons } from './settings-close-reasons';
import { SummaryStrip, useScrollToPart, type SummaryItem } from './settings-kit';
import { LarkAlertCard, useLarkAlert } from './settings-lark-alert';
import { lastScope, scopePath } from '../page-scope';
import { AGENT_AI_OLD, resolveSettingsTab, SETTINGS_TABS, type SettingsTab } from './settings-sections';

const useSettings = (): SettingsLoad => useApi<{ settings: Record<string, unknown> }>('/settings');

function BotTab() {
  const s = useSettings();
  const bots = useApi<{ bots: Bot[] }>('/bots');
  const list = bots.data?.bots ?? [];
  const priced = list.filter((b) => b.price_source !== 'none').length;
  const failed = list.filter((b) => b.price_last_check_at && !b.price_last_check_ok).length;
  const items: SummaryItem[] = [];
  if (bots.data) {
    items.push({ id: 'bot-nguon-gia', label: 'Bot', value: list.length ? `${list.length} bot, ${priced} có nguồn giá` : 'Chưa có bot nào', tone: list.length ? 'info' : 'warn' });
    items.push({ id: 'bot-nguon-gia', label: 'Kiểm nguồn giá gần nhất', value: failed ? `${failed} bot lỗi` : 'Không có lỗi', tone: failed ? 'bad' : 'ok' });
  }
  return (
    <>
      <SummaryStrip items={items} />
      <BotsCard list={bots} />
      <ReadKeepCard s={s} />
      <ProductFactsCard s={s} />
    </>
  );
}

function ReportTab() {
  const s = useSettings();
  const lark = useLarkAlert();
  const cr = useCloseReasons();
  const wait = s.data ? Number(s.data.settings.inbox_wait_minutes ?? 15) : null;
  const items: SummaryItem[] = [];
  if (wait !== null) items.push({ id: 'khach-cho', label: 'Báo đỏ khách chờ', value: `Quá ${wait} phút`, tone: 'info' });
  if (lark.view) {
    const v = lark.view;
    const on = [v.server_watch && 'máy chủ', v.wait && 'khách chờ'].filter(Boolean).join(', ');
    items.push({ id: 'canh-bao-lark', label: 'Cảnh báo Lark', value: !v.can_send ? 'Chưa gửi được' : on ? `Đang báo: ${on}` : 'Đang tắt', tone: !v.can_send ? 'bad' : on ? 'ok' : 'idle' });
  }
  if (cr.view) {
    const v = cr.view;
    items.push({ id: 'ly-do', label: 'Lý do không chốt', value: v.enabled ? `Tự chấm lúc ${String(v.run_hour).padStart(2, '0')}:00` : 'Chỉ chấm khi bấm', tone: v.enabled ? 'ok' : 'idle' });
  }
  return (
    <>
      <SummaryStrip items={items} />
      <WaitCard s={s} />
      <LarkAlertCard lark={lark} waitMinutes={wait} />
      <CloseReasonsCards cr={cr} />
    </>
  );
}

const ICON: Record<SettingsTab, ReactNode> = {
  bot: <Robot size={18} />,
  'bao-cao': <BellRinging size={18} />,
  'nhat-ky': <ClockCounterClockwise size={18} />,
};

const BODY: Record<SettingsTab, () => ReactNode> = {
  bot: () => <BotTab />,
  'bao-cao': () => <ReportTab />,
  'nhat-ky': () => <AuditCard />,
};

export function BotSettingsPage() {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('muc');
  const { tab, part, legacy } = resolveSettingsTab(wanted, params.get('phan'));
  // Cuộn tới thẻ xong thì bỏ ?phan= để tải lại trang không cuộn lần nữa
  useScrollToPart(part, () => setParams({ muc: tab }, { replace: true }));
  // Mục Kết nối dữ liệu cũ đã chuyển sang trang Kết nối: Sapo ở mục Sapo, quảng cáo ở mục Quảng cáo (giữ ?qc= kết quả đăng nhập)
  if (wanted === 'du-lieu') {
    const qc = params.get('qc');
    return <Navigate replace to={qc ? `/connect?kenh=quang-cao&qc=${encodeURIComponent(qc)}` : '/connect?kenh=sapo'} />;
  }
  // Phần AI đã chuyển sang Cài đặt › Agent AI của gian đang mở gần nhất
  if (wanted && wanted in AGENT_AI_OLD) {
    const sc = lastScope();
    const phan = params.get('phan') ?? AGENT_AI_OLD[wanted];
    return <Navigate replace to={sc ? `${scopePath(sc, 'setting/ai')}${phan ? `${sc.merged ? '&' : '?'}phan=${phan}` : ''}` : '/dashboard'} />;
  }
  if (legacy) return <Navigate replace to={`?muc=${tab}${part ? `&phan=${part}` : ''}`} />;
  return (
    <>
      <BotHead title="Cài đặt bot" />
      <Tabs
        className="pk-bs-tabs"
        activeKey={tab}
        destroyOnHidden
        onChange={(k) => setParams({ muc: k }, { replace: true })}
        items={SETTINGS_TABS.map((t) => ({
          key: t.key,
          label: <span className="pk-bs-tab-label">{ICON[t.key]}{t.label}</span>,
          children: <div className="pk-bot-main pk-bs-tab">{BODY[t.key]()}</div>,
        }))}
      />
    </>
  );
}
