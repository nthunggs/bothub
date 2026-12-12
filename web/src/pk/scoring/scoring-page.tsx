// Chấm điểm nhân sự trực chat page: /p/:pageKey/statistic/scoring. Chọn kỳ, bấm "Chấm điểm kỳ này" (Quản trị, Quản lý), xem bảng xếp hạng và chi tiết từng người.
// `ScoringView` là phần nội dung (gắn được vào danh sách tab Thống kê); `ScoringPage` là trang đứng riêng có tiêu đề và đường về Thống kê.
import { Alert, Button, ConfigProvider, DatePicker, Dropdown, Empty, Modal, Progress, Segmented, Select, Skeleton, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowClockwise, ArrowLeft, DownloadSimple, Play } from '@phosphor-icons/react';
import dayjs from 'dayjs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { useToast } from '../../components/toast';
import { scopePath, usePageScope } from '../page-scope';
import { pkPageTheme } from '../theme';
import { UserAvatar } from '../user-avatar';
import { dayCount, fmtPeriod, periodFor, samePeriod, todayVn, type Period, type PeriodKey } from './period';
import { buildCsv, buildExcelHtml, EXPORT_HEADERS, exportRows, fmtScore, saveText, splitRanking } from './rank';
import { GoogleReviewKpiCard } from './google-review-kpi';
import { AutoCard } from './auto-card';
import { ScoreDetail } from './score-detail';
import { isMissing, missingText, statusLabel } from './history-rows';
import { RunHistory } from './run-history';
import type { Estimate, LiveStart, Notes, Run, RunListItem, RunResponse, RunsResponse, ScoreRow, TeamHour } from './types';
import './scoring.css';

const PRESETS: { value: PeriodKey; label: string }[] = [
  { value: 'this-week', label: 'Tuần này' },
  { value: 'last-week', label: 'Tuần trước' },
  { value: 'this-month', label: 'Tháng này' },
  { value: 'custom', label: 'Tuỳ chọn' },
];
const POLL_MS = 3000;
const vnd = (v: number): string => `${Math.round(v).toLocaleString('vi-VN')} đ`;
const tokens = (v: number): string => v.toLocaleString('vi-VN');

function Who({ r }: { r: ScoreRow }) {
  if (r.kind !== 'staff') return <span className="pk-sc-who"><span className="pk-sc-who-other">{r.label}</span></span>;
  return <span className="pk-sc-who"><UserAvatar userId={r.user_id} name={r.label} size={24} /><span className="pk-sc-clip">{r.label}</span></span>;
}

function ScoreBar({ v }: { v: number | null }) {
  if (v === null) return <span className="pk-sc-dash">—</span>;
  return <span className="pk-sc-score"><b>{fmtScore(v)}</b><Progress percent={Math.max(0, Math.min(100, v))} showInfo={false} size={{ height: 4 }} strokeColor="#98a2b3" /></span>;
}

/** Giờ khách nhắn mà chưa ai trả lời, hoặc trả lời chậm hơn mục tiêu: chỗ hở của lịch trực. */
function TeamHours({ hours, notes }: { hours: TeamHour[]; notes: Notes }) {
  const rows = hours.filter((h) => h.khach_nhan > 0);
  if (!rows.length) return null;
  const flag = (h: TeamHour): string[] => [
    ...(h.chua_tra_loi > 0 ? [`${h.chua_tra_loi} khách chưa được trả lời`] : []),
    ...(h.phan_hoi_trung_vi_phut !== null && h.phan_hoi_trung_vi_phut > notes.target_min ? ['trả lời chậm hơn mục tiêu'] : []),
  ];
  const cols: ColumnsType<TeamHour> = [
    { title: 'Giờ khách nhắn', dataIndex: 'gio', render: (g: number) => `${String(g).padStart(2, '0')}:00` },
    { title: 'Lượt khách nhắn', dataIndex: 'khach_nhan', align: 'right' },
    { title: 'Chưa trả lời', dataIndex: 'chua_tra_loi', align: 'right' },
    { title: 'Trung vị chờ (phút)', dataIndex: 'phan_hoi_trung_vi_phut', align: 'right', render: (v: number | null) => fmtScore(v) },
    { title: 'Đạt mục tiêu', dataIndex: 'ti_le_dat_muc_tieu', align: 'right', render: (v: number | null) => (v === null ? '—' : `${fmtScore(v)}%`) },
    { title: 'Giờ hở người trực', render: (_, h) => flag(h).map((t) => <Tag key={t} color="orange">{t}</Tag>) },
  ];
  return (
    <section className="pk-sc-card">
      <div className="pk-sc-card-title">Theo giờ, cả nhóm</div>
      <div className="pk-sc-card-desc">Giờ khách nhắn (giờ Việt Nam). Giờ có khách bị bỏ sót hoặc trả lời chậm hơn mục tiêu {notes.target_min} phút là chỗ cần xếp thêm người trực.</div>
      <Table size="small" rowKey="gio" columns={cols} dataSource={rows} pagination={false} rowClassName={(h) => (flag(h).length ? 'pk-sc-gap-row' : '')} />
    </section>
  );
}

function Leaderboard({ run, data, onOpen }: { run: Run; data: RunResponse; onOpen: (id: number) => void }) {
  const { ranked, unranked, others } = splitRanking(data.scores);
  const { notes } = data;
  const rankOf = new Map(ranked.map((r, i) => [r.id, i + 1]));
  const cols: ColumnsType<ScoreRow> = [
    { title: 'Hạng', width: 64, align: 'center', render: (_, r) => rankOf.get(r.id) ?? <span className="pk-sc-dash">—</span> },
    { title: 'Nhân viên', width: 220, render: (_, r) => <Who r={r} /> },
    { title: 'Lượt trả lời', dataIndex: 'turns', align: 'right', width: 90 },
    { title: 'Phản hồi TB (phút)', align: 'right', width: 110, render: (_, r) => fmtScore(r.measures?.phan_hoi_tb_phut) },
    { title: 'Trung vị (phút)', align: 'right', width: 100, render: (_, r) => fmtScore(r.measures?.phan_hoi_trung_vi_phut) },
    { title: `Đạt ${notes.target_min} phút`, align: 'right', width: 90, render: (_, r) => (r.measures?.ti_le_dat_muc_tieu == null ? '—' : `${fmtScore(r.measures.ti_le_dat_muc_tieu)}%`) },
    { title: 'Điểm tốc độ', width: 110, render: (_, r) => <ScoreBar v={r.speed_score} /> },
    {
      title: 'Điểm chất lượng',
      width: 130,
      render: (_, r) => (
        <span>
          <ScoreBar v={r.quality_score} />
          {r.kind === 'staff' && <small className="pk-sc-sub">{r.sample_count} mẫu{r.quality && r.quality.loi_nang > 0 ? ` · ${r.quality.loi_nang} lỗi nặng` : ''}</small>}
        </span>
      ),
    },
    {
      title: 'Điểm doanh thu',
      width: 150,
      render: (_, r) => (
        <Tooltip title={notes.revenue}>
          <span>
            {r.revenue_score === null ? <span className="pk-sc-dash">—</span> : <ScoreBar v={r.revenue_score} />}
            {r.kind === 'staff' && r.measures?.so_don !== undefined && (
              <small className="pk-sc-sub">{r.measures.so_don} đơn · {(r.measures.doanh_thu_vnd ?? 0).toLocaleString('vi-VN')} đ</small>
            )}
          </span>
        </Tooltip>
      ),
    },
    { title: 'Điểm tổng', width: 110, render: (_, r) => (r.kind === 'staff' ? <ScoreBar v={r.total_score} /> : <span className="pk-sc-dash">—</span>) },
  ];
  const group = (title: string, rows: ScoreRow[], note?: string) =>
    rows.length ? { key: title, title, note, rows } : null;
  const groups = [
    group('Xếp hạng', ranked),
    group('Chưa xếp hạng', unranked, `Dưới ${notes.min_turns_to_rank} lượt trả lời hoặc dưới ${notes.min_samples_to_rank} mẫu đã chấm: nêu số, không xếp hạng.`),
    group('Để so, không có điểm tổng', others, 'Bot có dòng riêng. "Trả lời trên sàn" là tin trả lời thẳng trên app sàn, không biết ai gửi.'),
  ].filter((g): g is NonNullable<typeof g> => g !== null);
  if (!groups.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Kỳ này chưa có lượt trả lời nào" />;
  return (
    <>
      {groups.map((g) => (
        <div key={g.key} className="pk-sc-group">
          <div className="pk-sc-group-head"><b>{g.title}</b>{g.note && <span>{g.note}</span>}</div>
          <Table
            size="middle"
            rowKey="id"
            columns={cols}
            dataSource={g.rows}
            pagination={false}
            scroll={{ x: 1000 }}
            showHeader={g.key === groups[0]!.key}
            onRow={(r) => ({ onClick: () => onOpen(r.id), className: 'pk-sc-row', 'aria-label': `Xem chi tiết ${r.label}` })}
          />
        </div>
      ))}
      <div className="pk-sc-note">
        Bấm một dòng để xem theo ngày, theo giờ và từng hội thoại mẫu. Lượt chấm #{run.id}: {run.ai_calls} lượt gọi AI, {tokens(run.tokens_in + run.tokens_out)} token ({vnd(run.cost_vnd)}){run.ai_errors > 0 ? `, ${run.ai_errors} mẫu lỗi bị bỏ` : ''}.
      </div>
    </>
  );
}

const fmtLive = (t: string | number): string => new Date(t).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

/** Gian nối botHub giữa kỳ: số liệu chỉ tính từ lúc botHub bắt đầu nhận tin trực tiếp của gian, tin lịch sử kéo về không tính. */
function LiveStartNote({ items }: { items: LiveStart[] | undefined }) {
  if (!items?.length) return null;
  const lines = items.map((l) => (l.tu === null ? `${l.gian}: chưa nhận tin trực tiếp nào, chưa có số liệu` : `${l.gian}: tính từ ${fmtLive(l.tu)}`));
  return (
    <Alert
      type="info"
      showIcon
      message={items.length === 1 && items[0]!.tu !== null ? `Tính từ ${fmtLive(items[0]!.tu)}, lúc botHub bắt đầu nhận tin của gian này` : 'Có gian chỉ tính từ lúc botHub bắt đầu nhận tin của gian'}
      description={items.length === 1 ? 'Tin cũ kéo về khi nối gian không tính, vì botHub không biết lúc đó ai đã trả lời ở đâu.' : lines.join('. ')}
    />
  );
}

function HowItWorks({ notes }: { notes: Notes }) {
  return (
    <section className="pk-sc-card pk-sc-how">
      <div className="pk-sc-card-title">Cách tính</div>
      <ul className="pk-sc-ul">
        <li><b>Một lượt</b> = khách nhắn (một hay nhiều tin liền nhau) cho tới tin trả lời đầu tiên của bot hoặc nhân viên; lượt tính cho người trả lời. Tin tự động (thẻ do sàn tự gửi, tin tự động của Meta, tin trả lời đến trong 10 giây sau tin khách mà không gửi từ botHub hay công cụ khác như Sapo Chat) không tính là trả lời.</li>
        <li><b>Thời gian chờ</b> chỉ đếm trong giờ trực ({notes.shift}); đêm không tính.</li>
        <li><b>Điểm tốc độ</b>: 100 nếu trả lời trong {notes.target_min} phút, giảm đều về 0 ở {notes.ceiling_min} phút; điểm của người là trung bình các lượt.</li>
        <li><b>Điểm chất lượng</b>: AI đọc tối đa {notes.max_samples} hội thoại mẫu của mỗi người (đã che số điện thoại, địa chỉ), chấm 9 tiêu chí tư vấn 50%, văn phong 25%, thái độ 25%, mỗi tiêu chí kèm câu trích làm bằng chứng. Có lỗi nặng thì hội thoại đó 0 điểm.</li>
        <li><b>Điểm doanh thu</b>: {notes.revenue}.</li>
        <li><b>Điểm tổng</b> = doanh thu {notes.weights.revenue}% + tốc độ {notes.weights.speed}% + chất lượng {notes.weights.quality}%. Phần nào chưa có thì bỏ ra và chia lại trọng số trên phần còn lại.</li>
        <li><b>Xếp hạng</b> chỉ cho người từ {notes.min_turns_to_rank} lượt trả lời và {notes.min_samples_to_rank} mẫu trở lên.</li>
      </ul>
      <Alert type="warning" showIcon message="Điểm dùng để kèm người và tìm giờ hở người trực. Điểm không tự nối vào lương, thưởng, kỷ luật." />
    </section>
  );
}

export function ScoringView() {
  const scope = usePageScope();
  const toast = useToast();
  const idsKey = scope.ids.join(',');
  const [preset, setPreset] = useState<PeriodKey>('this-week');
  const [custom, setCustom] = useState<Period>(() => periodFor('this-week'));
  const [picked, setPicked] = useState<number | null>(null);
  const [openScore, setOpenScore] = useState<number | null>(null);
  const [estimate, setEstimate] = useState<{ est: Estimate } | null>(null);
  const [busy, setBusy] = useState(false);

  const period = useMemo<Period>(() => (preset === 'custom' ? custom : periodFor(preset)), [preset, custom]);
  const runsApi = useApi<RunsResponse>(idsKey ? `/pk/scoring/runs?page_ids=${idsKey}` : null);
  const runs = runsApi.data?.runs ?? [];
  const autoRun = runs.find((r) => samePeriod({ from: r.period_from, to: r.period_to }, period)) ?? null;
  const runId = picked ?? autoRun?.id ?? null;
  const runApi = useApi<RunResponse>(runId ? `/pk/scoring/runs/${runId}` : null);
  const run = runApi.data?.run ?? null;
  const active = run?.status === 'queued' || run?.status === 'running';

  // Đang chạy nền thì hỏi lại tiến độ mỗi 3 giây; xong thì làm mới danh sách lượt chấm một lần
  const { reload: reloadRun } = runApi;
  const { reload: reloadRuns } = runsApi;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(reloadRun, POLL_MS);
    return () => clearInterval(t);
  }, [active, reloadRun]);
  const status = run?.status;
  useEffect(() => {
    if (status === 'done' || status === 'failed') reloadRuns();
  }, [status, reloadRuns]);
  // Đổi gian hoặc đổi kỳ thì về lượt tự khớp kỳ; mở lại một lượt cũ khác kỳ thì giữ lượt đó chọn sẵn
  const pendingPick = useRef<number | null>(null);
  useEffect(() => {
    setPicked(pendingPick.current);
    pendingPick.current = null;
  }, [idsKey, period.from, period.to]);
  const openRun = (r: RunListItem): void => {
    if (samePeriod({ from: r.period_from, to: r.period_to }, period)) {
      setPicked(r.id);
    } else {
      pendingPick.current = r.id;
      setCustom({ from: r.period_from, to: r.period_to });
      setPreset('custom');
    }
    setOpenScore(null);
  };

  const canRun = runsApi.data?.can_run ?? false;
  const notes = runsApi.data?.notes ?? runApi.data?.notes ?? null;
  const spanOk = dayCount(period) >= 1 && dayCount(period) <= 93;

  const askEstimate = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<{ estimate: Estimate }>(`/pk/scoring/estimate?page_ids=${idsKey}&from=${period.from}&to=${period.to}`);
      setEstimate({ est: r.estimate });
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const start = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<{ id: number }>('/pk/scoring/runs', { method: 'POST', body: { page_ids: scope.ids, from: period.from, to: period.to } });
      setEstimate(null);
      setPicked(r.id);
      toast('Đã xếp hàng, đang chấm nền. Có thể đóng trang, kết quả vẫn lưu.');
      runsApi.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const continueMissing = async (): Promise<void> => {
    if (!run) return;
    setBusy(true);
    try {
      await api(`/pk/scoring/runs/${run.id}/continue`, { method: 'POST', body: {} });
      toast('Đã xếp hàng chấm tiếp các mẫu lỗi, mẫu đã chấm được giữ nguyên.');
      runApi.reload();
      runsApi.reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const data = runApi.data;
  const save = (kind: 'csv' | 'xls'): void => {
    if (!data || !notes) return;
    const rows = exportRows(data.scores, notes.min_turns_to_rank, notes.min_samples_to_rank);
    const name = `cham-diem-cs-${data.run.period_from}-${data.run.period_to}`;
    if (kind === 'csv') saveText(`${name}.csv`, 'text/csv', buildCsv(EXPORT_HEADERS, rows));
    else saveText(`${name}.xls`, 'application/vnd.ms-excel', buildExcelHtml(EXPORT_HEADERS, rows));
  };

  if (!scope.ids.length) return <Alert type="warning" showIcon message="Chưa chọn gian. Chọn một gian ở Bảng điều khiển để xem điểm." />;

  return (
    <div className="pk-sc-stack">
      <section className="pk-sc-card pk-sc-tools">
        <Segmented options={PRESETS} value={preset} onChange={(v) => setPreset(v as PeriodKey)} />
        {preset === 'custom' && (
          <DatePicker.RangePicker
            allowClear={false}
            format="D/M/YYYY"
            value={[dayjs(custom.from), dayjs(custom.to)]}
            disabledDate={(d) => d.isAfter(dayjs(todayVn()), 'day')}
            onChange={(v) => v?.[0] && v[1] && setCustom({ from: v[0].format('YYYY-MM-DD'), to: v[1].format('YYYY-MM-DD') })}
          />
        )}
        <span className="pk-sc-period">{fmtPeriod(period)} · {dayCount(period)} ngày</span>
        <span className="pk-sc-sp" />
        {runs.length > 0 && (
          <Select
            className="pk-sc-runsel"
            placeholder="Lượt chấm trước"
            value={runId ?? undefined}
            onChange={(v) => setPicked(v)}
            popupMatchSelectWidth={false}
            options={runs.map((r) => ({ value: r.id, label: `${fmtPeriod({ from: r.period_from, to: r.period_to })} · ${statusLabel(r)} · chạy ${new Date(r.created_at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` }))}
          />
        )}
        <Dropdown
          disabled={!data || run?.status !== 'done' || !data.scores.length}
          menu={{ items: [{ key: 'xls', label: 'Excel (.xls)', onClick: () => save('xls') }, { key: 'csv', label: 'CSV (.csv)', onClick: () => save('csv') }] }}
        >
          <Button icon={<DownloadSimple size={18} />} disabled={!data || run?.status !== 'done' || !data.scores.length}>Tải xuống</Button>
        </Dropdown>
        <Tooltip title="Làm mới">
          <Button icon={<ArrowClockwise size={18} />} aria-label="Làm mới" onClick={() => { runsApi.reload(); runApi.reload(); }} />
        </Tooltip>
        {canRun && (
          <Tooltip title={spanOk ? 'Chạy nền, không đặt lịch tự động' : 'Kỳ chấm tối đa 93 ngày'}>
            <Button type="primary" icon={<Play size={18} weight="fill" />} loading={busy} disabled={!spanOk || active} onClick={() => void askEstimate()}>
              Chấm điểm kỳ này
            </Button>
          </Tooltip>
        )}
      </section>

      {runsApi.error && !runsApi.data && <Alert type="error" showIcon message={runsApi.error} />}
      {runsApi.data?.self_only && <Alert type="info" showIcon message="Bạn chỉ thấy điểm của mình." />}

      {run && active && (
        <section className="pk-sc-card">
          <div className="pk-sc-card-title">{run.status === 'queued' ? 'Đang xếp hàng' : 'Đang chấm'}</div>
          <Progress percent={run.progress_total ? Math.round((100 * run.progress_done) / run.progress_total) : run.status === 'running' ? 5 : 0} status="active" />
          <div className="pk-sc-card-desc">
            {run.progress_total ? `${run.progress_done}/${run.progress_total} hội thoại mẫu đã chấm` : 'Đang đọc tin nhắn và tính số đo'} · kỳ {fmtPeriod({ from: run.period_from, to: run.period_to })}. Chạy nền, có thể đóng trang.
          </div>
        </section>
      )}
      {run?.status === 'failed' && <Alert type="error" showIcon message="Lượt chấm này lỗi" description={`${run.error ?? 'Không rõ lỗi'}${canRun ? '. Bấm "Chấm điểm kỳ này" để chạy lại.' : ''}`} />}
      {run && isMissing(run) && (
        <Alert
          type="warning"
          showIcon
          message={`Thiếu mẫu: ${missingText(run)}`}
          description="Lỗi nằm ở cổng AI, không phải ở nhân viên. Người thiếu mẫu có thể chưa có điểm chất lượng hoặc chưa được xếp hạng."
          action={canRun ? <Button size="small" type="primary" loading={busy} onClick={() => void continueMissing()}>Chấm tiếp các mẫu lỗi</Button> : undefined}
        />
      )}
      <AutoCard />
      {data?.summary?.ai_loi_het && <Alert type="warning" showIcon message="AI không chấm được mẫu nào, nên chưa có điểm chất lượng. Điểm tổng chỉ tính trên tốc độ." />}

      {!runId && !runsApi.loading && (
        <section className="pk-sc-card">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={canRun ? `Chưa chấm kỳ ${fmtPeriod(period)}. Bấm "Chấm điểm kỳ này" để chạy.` : `Chưa có lượt chấm kỳ ${fmtPeriod(period)}. Quản trị hoặc Quản lý bấm chấm thì điểm sẽ hiện ở đây.`}
          />
        </section>
      )}
      {runId && !data && !runApi.error && <Skeleton active paragraph={{ rows: 6 }} />}
      {runApi.error && !data && <Alert type="error" showIcon message={runApi.error} />}

      {data && run?.status === 'done' && (
        <>
          <LiveStartNote items={data.summary?.tinh_tu} />
          <section className="pk-sc-card">
            <div className="pk-sc-card-head">
              <div>
                <div className="pk-sc-card-title">Bảng điểm {fmtPeriod({ from: run.period_from, to: run.period_to })}</div>
                <div className="pk-sc-card-desc">{data.pages.map((p) => p.name).join(', ')}{data.summary ? ` · ${data.summary.luot_khach_nhan} lượt khách nhắn, ${data.summary.chua_tra_loi_tong} chưa được trả lời${data.summary.binh_luan_chua_tra_loi ? ` (chưa kể ${data.summary.binh_luan_chua_tra_loi} bình luận công khai chưa ai trả lời)` : ''}` : ''}</div>
              </div>
            </div>
            <Leaderboard run={run} data={data} onOpen={setOpenScore} />
          </section>
          {data.summary && data.notes && <TeamHours hours={data.summary.theo_gio_ca_nhom} notes={data.notes} />}
        </>
      )}
      <GoogleReviewKpiCard period={period} />
      <RunHistory runs={runs} currentId={runId} selfOnly={runsApi.data?.self_only ?? false} loading={runsApi.loading && !runsApi.data} onOpen={openRun} />
      {notes && <HowItWorks notes={notes} />}

      {runId && <ScoreDetail runId={runId} scoreId={openScore} onClose={() => setOpenScore(null)} />}

      <Modal
        open={estimate !== null}
        title="Chấm điểm kỳ này?"
        okText="Chấm điểm"
        cancelText="Không"
        confirmLoading={busy}
        onOk={() => void start()}
        onCancel={() => setEstimate(null)}
      >
        {estimate && (
          <div className="pk-sc-confirm">
            <p>Kỳ <b>{fmtPeriod(period)}</b>. Phần số đo tính bằng máy, không tốn token. Phần chất lượng nhờ AI đọc hội thoại mẫu:</p>
            <ul className="pk-sc-ul">
              <li>{estimate.est.staff} nhân viên, <b>{estimate.est.samples}</b> hội thoại mẫu (tối đa {notes?.max_samples ?? 8} mỗi người)</li>
              <li>Ước tính <b>≈ {tokens(estimate.est.tokens)} token</b> (≈ {tokens(notes?.tokens_per_sample ?? 4200)} mỗi hội thoại), khoảng {vnd(estimate.est.cost_vnd)}{estimate.est.model ? ` với model ${estimate.est.model}` : ''}{estimate.est.priced === false ? ' (ước tính theo giá mặc định, model này chưa có trong bảng giá)' : ''}</li>
              <li>Chạy nền ở máy chủ, có thanh tiến độ; không có lịch tự động, chỉ chạy khi bấm</li>
            </ul>
            <LiveStartNote items={estimate.est.tinh_tu} />
            {estimate.est.samples === 0 && <Alert type="info" showIcon message="Kỳ này chưa có nhân viên nào có hội thoại để chấm chất lượng; vẫn chấm được phần số đo." />}
          </div>
        )}
      </Modal>
    </div>
  );
}

/** Trang đứng riêng ở /p/:pageKey/statistic/scoring */
export function ScoringPage() {
  const scope = usePageScope();
  return (
    <ConfigProvider theme={pkPageTheme}>
      <div className="pk-sc">
        <div className="pk-sc-frame">
          <div className="pk-sc-head">
            <Link to={scopePath(scope, 'statistic/overview')} className="pk-sc-back"><ArrowLeft size={18} /> Thống kê</Link>
            <h2 className="pk-sc-title">Chấm điểm CS</h2>
          </div>
          <ScoringView />
        </div>
      </div>
    </ConfigProvider>
  );
}
