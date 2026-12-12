// Tab Đánh giá: đánh giá thật của page Facebook (đề xuất / không đề xuất) đã đồng bộ về botHub.
// Bấm "Làm mới" của màn thì máy chủ lấy lại đánh giá từ Meta rồi số liệu tải lại. Shopee, TikTok, Zalo chưa có nguồn.
import { Alert, Tabs } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { LegendBottom, LineBarChart } from './charts';
import { DataTable, type Col } from './data-table';
import { fmtBucket, fmtDateTime, fmtNum, fmtRatio } from './format';
import { useStat, useStatCtx } from './stat-context';
import type { FeedbackResponse, ReviewSync } from './types';
import { Card, Loadable, StatCell, n } from './ui';

type View = 'detail' | 'time' | 'page';

const NO_MARKETPLACE = 'Chưa nhận đánh giá từ app sàn';
const SYNC_TEXT: Record<ReviewSync['status'], string> = {
  never: 'Chưa đồng bộ lần nào (tự chạy mỗi 6 giờ, hoặc bấm Làm mới)',
  ok: 'Đã đồng bộ',
  no_token: 'Chưa có token Meta',
  no_permission: 'Thiếu quyền đọc đánh giá',
  error: 'Đồng bộ lỗi',
};
const REC = { positive: 'Đề xuất', negative: 'Không đề xuất' } as const;

export function FeedbackTab() {
  const { params } = useStatCtx();
  const [done, setDone] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [view, setView] = useState<View>('detail');
  const first = useRef(params.tick);
  const idsKey = params.pageIds.join(',');
  const st = useStat<FeedbackResponse>('feedback', { r: done || undefined });

  // Bấm "Làm mới" (tick đổi) thì lấy lại đánh giá từ Meta rồi tải lại số liệu
  useEffect(() => {
    if (params.tick === first.current) return;
    let alive = true;
    setSyncing(true);
    setSyncError(null);
    api('/pk/statistics/feedback/refresh', { method: 'POST', body: { page_ids: idsKey.split(',').map(Number) } })
      .catch((e: unknown) => alive && setSyncError(e instanceof Error ? e.message : 'Không đồng bộ được đánh giá'))
      .finally(() => {
        if (!alive) return;
        setSyncing(false);
        setDone((x) => x + 1);
      });
    return () => {
      alive = false;
    };
  }, [params.tick, idsKey]);

  const d = st.data?.data;
  const { columns, rows, total, name } = useMemo(() => {
    const rec = (r: { positive: number; negative: number; total: number; recommendRate: number | null }) => ({ total: r.total, positive: r.positive, negative: r.negative, rate: r.recommendRate });
    const counts: Col[] = [
      { key: 'total', title: 'Tổng đánh giá', kind: 'num' },
      { key: 'positive', title: 'Đề xuất', kind: 'num' },
      { key: 'negative', title: 'Không đề xuất', kind: 'num', width: 120 },
      { key: 'rate', title: 'Tỉ lệ đề xuất', kind: 'pct', emptyHint: false },
    ];
    if (view === 'detail') {
      const cols: Col[] = [
        { key: 'time', title: 'Thời gian', kind: 'text', locked: true, width: 140 },
        { key: 'page', title: 'Gian', kind: 'text', width: 160 },
        { key: 'reviewer', title: 'Người đánh giá', kind: 'text', width: 160 },
        { key: 'rec', title: 'Đánh giá', kind: 'text', width: 120 },
        { key: 'text', title: 'Nội dung', kind: 'text', width: 420 },
      ];
      return {
        columns: cols,
        rows: (d?.latest ?? []).map((x) => ({
          key: String(x.id),
          time: fmtDateTime(x.at),
          page: x.page_name,
          reviewer: x.reviewer ?? 'Ẩn danh',
          rec: x.recommendation ? REC[x.recommendation] : x.rating ? `${x.rating} sao` : '—',
          text: x.text ?? '',
        })),
        total: undefined,
        name: 'thong-ke-danh-gia-chi-tiet',
      };
    }
    const head: Col = view === 'time' ? { key: 'name', title: 'Thời gian', kind: 'date', locked: true, width: 130 } : { key: 'name', title: 'Gian', kind: 'text', locked: true, width: 220 };
    const list = view === 'time' ? (d?.byDay ?? []).map((r) => ({ key: r.key, name: r.key, ...rec(r) })) : (d?.byPage ?? []).map((r) => ({ key: r.key, name: r.name, ...rec(r) }));
    return { columns: [head, ...counts], rows: list, total: d ? { key: 'total', name: 'Tổng', ...rec(d.total) } : undefined, name: view === 'time' ? 'thong-ke-danh-gia-theo-ngay' : 'thong-ke-danh-gia-theo-gian' };
  }, [d, view]);

  return (
    <div className="pk-st-grid">
      {syncing ? <Alert type="info" showIcon message="Đang lấy đánh giá mới từ Facebook…" /> : null}
      {syncError ? <Alert type="warning" showIcon message={syncError} /> : null}
      <Loadable state={st} height={420}>
        {({ data, unsupported }) => (
          <div className="pk-st-grid">
            {data.allTime ? (
              <Card title="Đánh giá mọi thời gian" desc="Toàn bộ đánh giá của trang trên Facebook, đếm ở lần đồng bộ gần nhất; không phụ thuộc khoảng ngày đã chọn">
                <div className="pk-st-cells five">
                  <StatCell label="Tổng đánh giá" value={`${data.allTime.capped ? '≥ ' : ''}${n(data.allTime.total)}`} />
                  <StatCell label="Đề xuất" value={n(data.allTime.positive)} />
                  <StatCell label="Không đề xuất" value={n(data.allTime.negative)} />
                  <StatCell label="Tỉ lệ đề xuất" value={data.allTime.recommendRate === null ? '—' : fmtRatio(data.allTime.recommendRate)} hint="Đề xuất / (đề xuất + không đề xuất)" />
                  <StatCell
                    label="Sao trung bình"
                    value={data.allTime.avgRating === null ? '—' : `${fmtNum(Math.round(data.allTime.avgRating * 10) / 10)} / 5`}
                    hint={`Đánh giá kiểu chấm sao của Facebook trước đây: ${n(data.allTime.rated)} đánh giá`}
                  />
                </div>
                <div className="pk-st-note">
                  Chỉ là số đếm. Tên người viết và nội dung của đánh giá cũ hơn {n(data.retentionDays)} ngày không lưu trong botHub; muốn đọc thì mở mục Đánh giá của trang trên Facebook.
                  {data.allTime.capped ? ' Trang có nhiều đánh giá hơn mức botHub lấy về, nên các số trên là mức tối thiểu.' : ''}
                </div>
              </Card>
            ) : null}
            <div className="pk-st-row">
              <Card title="Đánh giá" desc="Đánh giá của khách trên trang Facebook trong khoảng ngày đã chọn" className="pk-st-col-2">
                <div className="pk-st-cells four">
                  <StatCell label="Tổng đánh giá" value={n(data.total.total)} cur={data.total.total} prev={data.prev.total} />
                  <StatCell label="Đề xuất" value={n(data.total.positive)} cur={data.total.positive} prev={data.prev.positive} />
                  <StatCell label="Không đề xuất" value={n(data.total.negative)} cur={data.total.negative} prev={data.prev.negative} />
                  <StatCell
                    label="Tỉ lệ đề xuất"
                    value={data.total.recommendRate === null ? '—' : fmtRatio(data.total.recommendRate)}
                    hint="Đề xuất / (đề xuất + không đề xuất)"
                  />
                </div>
                <LineBarChart
                  height={220}
                  labels={data.keys}
                  fmtLabel={(k) => fmtBucket(k).slice(0, 5)}
                  series={[
                    { name: 'Đề xuất', color: '#0b9c69', values: data.byDay.map((r) => r.positive), type: 'bar' },
                    { name: 'Không đề xuất', color: '#ff4d4f', values: data.byDay.map((r) => r.negative), type: 'bar' },
                  ]}
                />
                <LegendBottom items={[{ name: 'Đề xuất', color: '#0b9c69' }, { name: 'Không đề xuất', color: '#ff4d4f' }]} />
              </Card>
              <Card title="Nguồn đánh giá" desc="Tình trạng lấy đánh giá từ Meta" className="pk-st-col-1">
                <ul className="pk-st-waitlist">
                  {data.sync.map((s) => (
                    <li key={s.page}>
                      <b>{s.name}</b>: {SYNC_TEXT[s.status]}
                      {s.detail ? ` (${s.detail})` : ''}
                      {s.succeeded_at ? `. Lần đồng bộ được gần nhất: ${fmtDateTime(s.succeeded_at)}` : ''}
                      {s.status === 'ok' ? `. Meta trả về ${n(s.fetched)} đánh giá, botHub đang lưu ${n(s.stored)}` : ''}
                      {s.status === 'ok' && s.fetched > s.stored ? ` (chỉ giữ đánh giá trong ${n(data.retentionDays)} ngày gần nhất; đánh giá cũ hơn không hiện ở đây)` : ''}
                    </li>
                  ))}
                  {data.unsupported.map((u) => (
                    <li key={u.id}>
                      <b>{u.name}</b>: {u.reason === 'marketplace' ? unsupported.marketplace || NO_MARKETPLACE : 'Gian chưa nối app Meta nên chưa lấy được đánh giá'}
                    </li>
                  ))}
                </ul>
                {!data.sync.length && !data.unsupported.length ? <div className="pk-st-note">Chưa có gian nào.</div> : null}
              </Card>
            </div>
          </div>
        )}
      </Loadable>
      <DataTable
        title={
          <Tabs
            size="small"
            activeKey={view}
            onChange={(k) => setView(k as View)}
            items={[
              { key: 'detail', label: 'Chi tiết đánh giá' },
              { key: 'time', label: 'Theo ngày' },
              { key: 'page', label: 'Theo gian' },
            ]}
          />
        }
        desc={view === 'detail' ? 'Đánh giá mới nhất (tối đa 100)' : undefined}
        name={name}
        loading={st.loading}
        columns={columns}
        rows={rows}
        total={total}
        emptyText="Chưa có đánh giá trong kỳ"
      />
    </div>
  );
}
