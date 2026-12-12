// Thống kê kiểu Pancake: /p/:pageKey/statistic/:tab. Khung 1440 căn giữa: cột 9 tab 280 bên trái; vùng nội dung 1160.
// Tab Tổng quan chỉ có nút chọn kỳ ("30 ngày") cạnh tiêu đề; các tab khác có thanh trắng: khoảng ngày giờ, In, Tải xuống, làm mới.
import { Alert, Button, ConfigProvider, Dropdown, Tooltip } from 'antd';
import {
  ArrowClockwise,
  CaretDown,
  ChatCircleDots,
  Check,
  ClockCounterClockwise,
  DownloadSimple,
  Flag,
  Medal,
  Megaphone,
  Phone,
  Printer,
  Pulse,
  Robot,
  Star,
  Tag,
  TrendUp,
  UsersThree,
} from '@phosphor-icons/react';
import { useMemo, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '../../api';
import { canSeeStats, useUser } from '../../auth';
import { scopePath, usePageScope } from '../page-scope';
import { defaultRange, overviewPeriods, rangeToApi, StatDateRange, type DayRange } from './date-range';
import { pkPageTheme } from '../theme';
import { StatCtx, type StatParams } from './stat-context';
import { EngagementTab } from './tab-engagement';
import { ExportTab } from './tab-export';
import { OverviewTab } from './tab-overview';
import { PageTab } from './tab-page';
import { TagTab } from './tab-tag';
import { AdsTab } from './tab-ads';
import { BotTab } from './tab-bot';
import { UpsellTab } from './tab-upsell';
import { CallCenterTab } from './tab-unsupported';
import { FeedbackTab } from './tab-feedback';
import { UserTab } from './tab-user';
import { buildCsv, buildExcelHtml, saveText, type ExportSpec } from './table-export';
import type { TabKey } from './types';
import { ScoringView } from '../scoring/scoring-page';
import './statistics.css';

interface TabDef {
  key: TabKey;
  label: string;
  icon: ReactNode;
  view: () => ReactNode;
}

/** Đúng thứ tự và nhãn của Pancake. */
export const STAT_TABS: TabDef[] = [
  { key: 'overview', label: 'Tổng quan', icon: <Pulse size={20} />, view: () => <OverviewTab /> },
  { key: 'page', label: 'Trang', icon: <Flag size={20} />, view: () => <PageTab /> },
  { key: 'user', label: 'Nhân viên', icon: <UsersThree size={20} />, view: () => <UserTab /> },
  // Gợi ý upsell, cross-sell, CTKM sau khi duyệt đơn: doanh số ghi nhận theo nhân viên, số lần hiện và chèn lời mời; theo ngày và nhân viên của thanh trên
  { key: 'upsell', label: 'Up AOV', icon: <TrendUp size={20} />, view: () => <UpsellTab /> },
  // Chấm điểm nhân sự trực chat (bộ quy tắc chấm điểm CS): có bộ chọn kỳ riêng nên ẩn thanh ngày chung
  { key: 'scoring', label: 'Chấm điểm CS', icon: <Medal size={20} />, view: () => <ScoringView /> },
  // Bảng điểm bot xem theo tuần, không theo khoảng ngày chung
  { key: 'bot', label: 'Bảng điểm bot', icon: <Robot size={20} />, view: () => <BotTab /> },
  { key: 'engagement', label: 'Tương tác', icon: <ChatCircleDots size={20} />, view: () => <EngagementTab /> },
  { key: 'tag', label: 'Thẻ hội thoại', icon: <Tag size={20} />, view: () => <TagTab /> },
  { key: 'call-center', label: 'Tổng đài', icon: <Phone size={20} />, view: () => <CallCenterTab /> },
  // Gộp cả "Dashboard Ads" cũ: đường dẫn statistic/ads-dashboard chuyển về đây (TAB_ALIASES)
  { key: 'ads', label: 'Quảng cáo', icon: <Megaphone size={20} />, view: () => <AdsTab /> },
  { key: 'feedback', label: 'Đánh giá', icon: <Star size={20} />, view: () => <FeedbackTab /> },
  { key: 'export', label: 'Sao lưu', icon: <ClockCounterClockwise size={20} />, view: () => <ExportTab /> },
];

/** Tab cũ đã gộp vào tab khác: giữ đường dẫn đã lưu không gãy */
const TAB_ALIASES: Record<string, TabKey> = { 'ads-dashboard': 'ads' };

/** Thống kê chỉ Quản lý trở lên: vai khác vào thẳng đường dẫn thì về trang hội thoại của gian đang mở. */
export function StatisticsPage() {
  const user = useUser();
  const scope = usePageScope();
  if (!canSeeStats(user)) return <Navigate to={scopePath(scope)} replace />;
  return <StatisticsView />;
}

function StatisticsView() {
  const { tab = 'overview' } = useParams();
  const scope = usePageScope();
  const navigate = useNavigate();
  const [range, setRange] = useState<DayRange>(defaultRange);
  const [tick, setTick] = useState(0);
  const [download, setDownload] = useState<ExportSpec | null>(null);
  const [periodOpen, setPeriodOpen] = useState(false);
  const active = STAT_TABS.find((t) => t.key === tab);

  const api = useMemo(() => rangeToApi(range), [range]);
  // usePageScope trả mảng mới mỗi lần vẽ nên khoá theo chuỗi để ngữ cảnh không đổi vô cớ
  const idsKey = scope.ids.join(',');
  const ctx = useMemo<{ params: StatParams; setDownload: (s: ExportSpec | null) => void }>(
    () => ({ params: { pageIds: idsKey ? idsKey.split(',').map(Number) : [], from: api.from, to: api.to, tick }, setDownload }),
    [idsKey, api.from, api.to, tick],
  );

  // Kỳ xem lùi về trước ngày botHub bắt đầu ghi nhận gian: báo rõ để không đọc nhầm "Khách mới" và % so kỳ trước
  const coverage = useApi<{ since: number | null }>(idsKey ? `/pk/statistics/coverage?page_ids=${idsKey}` : null);
  const since = coverage.data?.since ?? null;
  const partial = since !== null && Date.parse(api.from) < since;

  if (!active) return <Navigate to={scopePath(scope, `statistic/${TAB_ALIASES[tab] ?? 'overview'}`)} replace />;

  const save = (kind: 'csv' | 'xls'): void => {
    if (!download) return;
    if (kind === 'csv') saveText(`${download.name}.csv`, 'text/csv', buildCsv(download));
    else saveText(`${download.name}.xls`, 'application/vnd.ms-excel', buildExcelHtml(download));
  };

  const periods = overviewPeriods();
  const fmtKey = (r: DayRange): string => `${r[0].format('YYYY-MM-DD HH:mm')}|${r[1].format('YYYY-MM-DD HH:mm')}`;
  const periodLabel = periods.find((p) => fmtKey(p.value) === fmtKey(range))?.label ?? `${range[0].format('D/M')} - ${range[1].format('D/M')}`;
  const isOverview = active.key === 'overview';

  return (
    <ConfigProvider theme={pkPageTheme}>
    <div className="pk-st">
      <div className="pk-st-frame">
      <nav className="pk-st-nav" aria-label="Các tab thống kê">
        <div className="pk-st-nav-title">Thống kê</div>
        {STAT_TABS.map((t) => (
          <button key={t.key} type="button" className={t.key === active.key ? 'on' : ''} aria-current={t.key === active.key ? 'page' : undefined} onClick={() => navigate(scopePath(scope, `statistic/${t.key}`))}>
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
      <div className="pk-st-main">
        <div className={`pk-st-head${isOverview ? ' tight' : ''}`}>
          <h2 className="pk-st-title">{active.label}</h2>
          {isOverview ? (
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              open={periodOpen}
              onOpenChange={setPeriodOpen}
              dropdownRender={() => (
                <div className="pk-st-period-menu" role="menu">
                  {periods.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      role="menuitemradio"
                      aria-checked={p.label === periodLabel}
                      className={p.label === periodLabel ? 'on' : ''}
                      onClick={() => {
                        setRange(p.value);
                        setPeriodOpen(false);
                      }}
                    >
                      {p.label}
                      {p.label === periodLabel ? <Check size={16} color="#105ce2" /> : null}
                    </button>
                  ))}
                </div>
              )}
            >
              <Button className={`pk-st-period${periodOpen ? ' open' : ''}`} iconPosition="end" icon={<CaretDown size={20} />}>
                {periodLabel}
              </Button>
            </Dropdown>
          ) : null}
        </div>
        {isOverview || active.key === 'scoring' || active.key === 'bot' ? null : (
          <div className="pk-st-tools">
            <StatDateRange value={range} onChange={setRange} />
            <span className="sp" />
            {active.key !== 'tag' ? (
              <Button className="pk-st-tool print" icon={<Printer size={20} />} onClick={() => window.print()}>
                In
              </Button>
            ) : null}
            <Dropdown
              disabled={!download}
              menu={{
                items: [
                  { key: 'xls', label: 'Excel (.xls)', onClick: () => save('xls') },
                  { key: 'csv', label: 'CSV (.csv)', onClick: () => save('csv') },
                ],
              }}
            >
              <Button className="pk-st-tool" icon={<DownloadSimple size={20} />} disabled={!download}>
                Tải xuống
              </Button>
            </Dropdown>
            <Tooltip title="Làm mới">
              <Button className="pk-st-tool icon" icon={<ArrowClockwise size={20} />} aria-label="Làm mới" onClick={() => setTick((t) => t + 1)} />
            </Tooltip>
          </div>
        )}
        {partial && active.key !== 'scoring' && active.key !== 'bot' && active.key !== 'export' ? (
          <Alert
            className="pk-st-coverage"
            type="info"
            showIcon
            message={`botHub ghi nhận ${scope.ids.length > 1 ? 'các gian này' : 'gian này'} từ ${new Date(since).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}. Số liệu trước ngày đó không đầy đủ, nên “Khách mới” và phần trăm so với kỳ trước chưa phản ánh đúng.`}
          />
        ) : null}
        <div className="pk-st-content">
          {scope.ids.length ? (
            <StatCtx.Provider value={ctx}>
              <div key={`${active.key}-${idsKey}`}>{active.view()}</div>
            </StatCtx.Provider>
          ) : (
            <Alert type="warning" showIcon message="Chưa chọn gian. Chọn một gian ở Bảng điều khiển để xem thống kê." />
          )}
        </div>
      </div>
      </div>
    </div>
    </ConfigProvider>
  );
}
