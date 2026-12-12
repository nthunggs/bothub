// Tổng quan bot (/bot/tong-quan): số trong ngày (tin khách, bot soạn, chuyển người, tiền AI), cột 24 giờ, nhân viên dùng nháp thế nào,
// việc cần làm (đề xuất sổ tay, lượt bot không trả lời) và bảng từng gian hôm nay. Chỉ đọc /stats/today và /pages.
import { Button, Progress, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowClockwise, ChatCircleText, ChatsCircle, CurrencyCircleDollar, EnvelopeSimple, Robot, UserSwitch } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { useUser } from '../../auth';
import { capsOf, fmtNum, fmtVnd, MODE_LABEL } from '../../lib';
import { PlatformLogo } from '../../pages/inbox/platform';
import type { PageItem, PagesResponse, TodayStats } from '../../types';
import { BotHead, LoadState, Panel } from './bot-kit';

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function Kpi({ icon, tone, label, value, hint, children }: { icon: ReactNode; tone: string; label: string; value: string; hint: ReactNode; children?: ReactNode }) {
  return (
    <div className="pk-ov-kpi">
      <span className={`pk-ov-icon ${tone}`} aria-hidden="true">{icon}</span>
      <div className="pk-ov-kpi-body">
        <div className="pk-ov-kpi-label">{label}</div>
        <div className="pk-ov-kpi-value">{value}</div>
        <div className="pk-ov-kpi-hint">{hint}</div>
        {children}
      </div>
    </div>
  );
}

/** Cột 24 giờ: phần xanh là bot đã soạn hoặc gửi, phần xám là tin còn lại; có đường lưới và nhãn giờ mỗi 3 giờ. */
function HourlyChart({ data }: { data: TodayStats['hourly'] }) {
  const max = Math.max(1, ...data.map((h) => h.total));
  const step = max <= 4 ? 1 : Math.ceil(max / 4);
  const top = step * Math.ceil(max / step);
  const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step).reverse();
  return (
    <div className="pk-ov-chart" role="img" aria-label="Số tin khách theo giờ trong 24 giờ qua, phần bot xử lý tô xanh">
      <div className="pk-ov-axis">{ticks.map((t) => <span key={t}>{t}</span>)}</div>
      <div className="pk-ov-plot">
        <div className="pk-ov-grid">{ticks.map((t) => <i key={t} />)}</div>
        <div className="pk-ov-bars">
          {data.map((h) => {
            const hour = new Date(h.hour).getHours();
            const rest = Math.max(0, h.total - h.bot);
            return (
              <Tooltip key={h.hour} title={`${hour} giờ: ${h.total} tin khách, bot xử lý ${h.bot}`}>
                <div className="pk-ov-col">
                  <div className="pk-ov-stack" style={{ height: `${(h.total / top) * 100}%` }}>
                    <span className="rest" style={{ flexGrow: rest }} />
                    <span className="bot" style={{ flexGrow: h.bot }} />
                  </div>
                  <span className="pk-ov-hour">{hour % 3 === 0 ? `${hour}h` : ''}</span>
                </div>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Nhân viên làm gì với câu bot soạn: gửi nguyên, sửa rồi gửi, bỏ. */
function DraftUse({ s }: { s: TodayStats }) {
  const total = s.staffVerbatim + s.staffEdited + s.staffDiscarded;
  const rows = [
    { key: 'keep', label: 'Gửi nguyên', n: s.staffVerbatim },
    { key: 'edit', label: 'Sửa rồi gửi', n: s.staffEdited },
    { key: 'drop', label: 'Bỏ, tự viết', n: s.staffDiscarded },
  ];
  if (total === 0) return <p className="pk-bot-muted" style={{ margin: 0 }}>Hôm nay nhân viên chưa dùng câu nháp nào của bot.</p>;
  return (
    <div className="pk-ov-use">
      <div className="pk-ov-use-bar" aria-hidden="true">
        {rows.map((r) => r.n > 0 && <span key={r.key} className={r.key} style={{ flexGrow: r.n }} />)}
      </div>
      {rows.map((r) => (
        <div key={r.key} className="pk-ov-use-row">
          <i className={r.key} />
          <span>{r.label}</span>
          <b className="pk-bot-num">{fmtNum(r.n)}</b>
          <span className="pk-bot-muted pk-bot-num">{pct(r.n, total)}%</span>
        </div>
      ))}
    </div>
  );
}

/** Chế độ đang bật của một gian, mỗi loại tin một chip. Comment chỉ hiện ở nền tảng có bình luận (sàn không có). */
function ModeChips({ page: p }: { page: PageItem }) {
  const caps = capsOf(p.platform); // null = nền tảng có loại tin này
  const showInbox = caps.inbox === null && p.mode_inbox !== 'off';
  const showComment = caps.comment === null && p.mode_comment !== 'off';
  if (!showInbox && !showComment) return <span className="pk-bot-muted">Mọi loại tin đang tắt</span>;
  return (
    <>
      {showInbox && <span className={`pk-ov-mode ${p.mode_inbox}`}><EnvelopeSimple size={14} />Inbox<b>{MODE_LABEL[p.mode_inbox]}</b></span>}
      {showComment && <span className={`pk-ov-mode ${p.mode_comment}`}><ChatsCircle size={14} />Comment<b>{MODE_LABEL[p.mode_comment]}</b></span>}
    </>
  );
}

export function OverviewPage() {
  const isAdmin = useUser().role === 'admin';
  const stats = useApi<TodayStats>('/stats/today');
  const pages = useApi<PagesResponse>('/pages');
  const s = stats.data;
  const reload = (): void => {
    stats.reload();
    pages.reload();
  };
  const all = (pages.data?.groups ?? []).flatMap((g) => g.pages);
  // Gian có tin hôm nay hoặc đang bật bot, nhiều tin lên trước
  const active = all.filter((p) => p.today_total > 0 || p.enabled).sort((a, b) => b.today_total - a.today_total || Number(b.enabled) - Number(a.enabled));
  const onCount = all.filter((p) => p.enabled).length;
  const handled = s ? s.drafted + s.sent : 0;
  const budgetPct = s && s.budgetVnd > 0 ? Math.min(100, pct(s.costMonthVnd, s.budgetVnd)) : 0;

  const columns: ColumnsType<PageItem> = [
    {
      title: 'Gian',
      key: 'name',
      render: (_, p) => (
        <div className="pk-bot-page-cell">
          <PlatformLogo platform={p.platform} size={22} />
          <div className="pk-bot-cell-main">
            <strong className="pk-bot-ellipsis" title={p.name}>{p.name}</strong>
            <span className="pk-bot-cell-sub">{p.bot_name ?? 'Chưa chọn bot'}</span>
          </div>
        </div>
      ),
    },
    {
      title: 'Bot',
      key: 'state',
      width: 350,
      render: (_, p) =>
        p.enabled ? (
          <span className="pk-ov-state"><Tag className="pk-conn-status ok">Đang bật</Tag><ModeChips page={p} /></span>
        ) : (
          <Tag className="pk-conn-status">Đang tắt</Tag>
        ),
    },
    { title: 'Tin khách', key: 'total', width: 100, align: 'right', render: (_, p) => <span className="pk-bot-num">{fmtNum(p.today_total)}</span> },
    { title: 'Bot soạn nháp', key: 'drafted', width: 120, align: 'right', render: (_, p) => <span className="pk-bot-num">{fmtNum(p.today_drafted)}</span> },
    { title: 'Đã gửi', key: 'sent', width: 90, align: 'right', render: (_, p) => <span className="pk-bot-num">{fmtNum(p.today_sent)}</span> },
    { title: 'Chuyển người', key: 'handoff', width: 120, align: 'right', render: (_, p) => <span className="pk-bot-num">{fmtNum(p.today_handoff)}</span> },
  ];

  return (
    <>
      <BotHead
        title="Tổng quan bot"
        extra={
          <Button icon={<ArrowClockwise size={16} />} onClick={reload} loading={stats.loading && !!s}>
            Làm mới
          </Button>
        }
      />
      <LoadState loading={stats.loading && !s} error={stats.error} onRetry={stats.reload}>
        {s && (
          <>
            <div className="pk-ov-kpis">
              <Kpi icon={<ChatCircleText size={22} />} tone="blue" label="Tin khách hôm nay" value={fmtNum(s.customerMessages)} hint={<>Bot xử lý <b>{pct(handled, s.customerMessages)}%</b> · {onCount} gian đang bật bot</>} />
              <Kpi icon={<Robot size={22} />} tone="green" label="Bot soạn hôm nay" value={fmtNum(handled)} hint={<>Đã gửi tới khách {fmtNum(s.sent)}</>} />
              <Kpi icon={<UserSwitch size={22} />} tone="orange" label="Chuyển người" value={fmtNum(s.handoff)} hint={<>{fmtNum(s.unanswered)} bot không trả lời được · {fmtNum(s.blocked)} bị chặn</>} />
              <Kpi icon={<CurrencyCircleDollar size={22} />} tone="purple" label="Tiền AI tháng này" value={fmtVnd(s.costMonthVnd)} hint={s.budgetVnd > 0 ? `${budgetPct}% hạn mức ${fmtVnd(s.budgetVnd)}` : 'Chưa đặt hạn mức'}>
                {s.budgetVnd > 0 && <Progress percent={budgetPct} showInfo={false} size="small" strokeColor={budgetPct >= 90 ? '#d92d20' : '#7c3aed'} aria-label="Đã dùng hạn mức tiền AI" />}
              </Kpi>
            </div>

            <div className="pk-ov-row">
              <Panel
                className="pk-ov-wide"
                title="24 giờ qua"
                extra={
                  <span className="pk-bot-legend">
                    <span><i className="pk-bot-dot bot" />Bot xử lý</span>
                    <span><i className="pk-bot-dot rest" />Còn lại</span>
                  </span>
                }
              >
                <HourlyChart data={s.hourly} />
              </Panel>
              <div className="pk-ov-side">
                <Panel title="Nhân viên dùng câu nháp">
                  <DraftUse s={s} />
                </Panel>
                <Panel title="Cần xem">
                  <ul className="pk-ov-todo">
                    <li>
                      <span>Đề xuất sổ tay chờ duyệt</span>
                      {s.pendingSuggestions > 0 ? <Link to="/bot/so-tay">{fmtNum(s.pendingSuggestions)} đề xuất</Link> : <span className="pk-bot-muted">Không có</span>}
                    </li>
                    <li>
                      <span>Lượt chuyển người hôm nay</span>
                      {s.handoff > 0 ? <Link to="/bot/hoi-thoai?trang-thai=handoff">{fmtNum(s.handoff)} lượt</Link> : <span className="pk-bot-muted">Không có</span>}
                    </li>
                    <li>
                      <span>Lượt bị chặn hôm nay</span>
                      {s.blocked > 0 ? <Link to="/bot/hoi-thoai?trang-thai=blocked">{fmtNum(s.blocked)} lượt</Link> : <span className="pk-bot-muted">Không có</span>}
                    </li>
                  </ul>
                </Panel>
              </div>
            </div>
          </>
        )}
      </LoadState>

      <Panel title="Theo gian hôm nay" extra={isAdmin && <Link to="/connect">Bật, tắt bot ở Connect</Link>} flush>
        <LoadState loading={pages.loading && !pages.data} error={pages.error} onRetry={pages.reload}>
          {active.length === 0 ? (
            <p className="pk-conn-empty">Hôm nay chưa có tin khách và chưa gian nào bật bot.</p>
          ) : (
            <div className="pk-bot-table pk-ov-table">
              <Table<PageItem> rowKey="id" size="middle" columns={columns} dataSource={active} pagination={false} />
            </div>
          )}
        </LoadState>
      </Panel>
    </>
  );
}
