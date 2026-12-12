// Thẻ "Đánh giá Google" của Chấm điểm CS: điểm riêng, không cộng vào điểm tổng. Số xin, số đánh giá về, tỉ lệ, sao trung bình theo nhân viên và cửa hàng;
// Quản lý trở lên chỉnh được người được tính cho từng đánh giá.
import { App as AntApp, Alert, Collapse, Empty, Select, Skeleton, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Star } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { UserAvatar } from '../user-avatar';
import { fmtPeriod, type Period } from './period';
import { fmtScore } from './rank';

interface StaffRow {
  user_id: number;
  name: string;
  page_id: number | null;
  asks: number;
  reviews: number;
  avgStars: number | null;
  rate: number | null;
  score: number | null;
}
interface StoreRow {
  page_id: number;
  name: string;
  asks: number;
  reviews: number;
  attributed: number;
  avg_stars: number | null;
}
interface Kpi {
  team: boolean;
  can_edit: boolean;
  min_asks: number;
  staff: StaffRow[];
  stores: StoreRow[];
}
interface ReviewRow {
  page_id: number;
  review_id: string;
  store: string;
  stars: number;
  at: string;
  reviewer: string | null;
  text: string | null;
  staff_user_id: number | null;
  method: 'customer_name' | 'staff_mention' | 'manual' | null;
}
const METHOD: Record<string, string> = { customer_name: 'Khớp tên khách', staff_mention: 'Nhắc tên nhân viên', manual: 'Chỉnh tay' };
const fmtAt = (iso: string): string => new Date(iso).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });

function Reviews({ period, staff, canEdit, onChanged }: { period: Period; staff: StaffRow[]; canEdit: boolean; onChanged: () => void }) {
  const { message } = AntApp.useApp();
  const list = useApi<{ reviews: ReviewRow[] }>(`/pk/google-review/reviews?from=${period.from}&to=${period.to}`);
  const [busy, setBusy] = useState<string | null>(null);
  if (list.error) return <Alert type="error" showIcon message={list.error} />;
  if (!list.data) return <Skeleton active paragraph={{ rows: 3 }} />;
  const set = async (r: ReviewRow, staffId: number | null): Promise<void> => {
    setBusy(r.review_id);
    try {
      await api(`/pk/google-review/reviews/${r.page_id}/${encodeURIComponent(r.review_id)}/attribution`, { method: 'PUT', body: { staff_user_id: staffId } });
      message.success('Đã đổi người được tính');
      list.reload();
      onChanged();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const cols: ColumnsType<ReviewRow> = [
    { title: 'Ngày', width: 64, render: (_, r) => fmtAt(r.at) },
    { title: 'Cửa hàng', dataIndex: 'store', width: 150 },
    { title: 'Khách', width: 150, render: (_, r) => r.reviewer ?? '—' },
    { title: 'Sao', width: 56, align: 'right', render: (_, r) => (r.stars ? r.stars : '—') },
    { title: 'Lời đánh giá', render: (_, r) => <span className="pk-sc-clip" title={r.text ?? undefined}>{(r.text ?? '').replace(/^[★☆]+\n?/, '') || '—'}</span> },
    {
      title: 'Tính cho',
      width: 220,
      render: (_, r) => {
        const opts = staff.filter((s) => s.page_id === r.page_id || s.user_id === r.staff_user_id).map((s) => ({ value: s.user_id, label: s.name }));
        const how = r.method ? <small className="pk-sc-sub">{METHOD[r.method]}</small> : null;
        return canEdit ? (
          <span>
            <Select
              size="small" allowClear style={{ width: 160 }} placeholder="Chưa rõ" loading={busy === r.review_id} value={r.staff_user_id ?? undefined}
              options={opts} onChange={(v) => void set(r, v ?? null)} aria-label="Người được tính đánh giá này"
            />
            {how}
          </span>
        ) : (
          <span>{staff.find((s) => s.user_id === r.staff_user_id)?.name ?? 'Chưa rõ'}{how}</span>
        );
      },
    },
  ];
  if (!list.data.reviews.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Kỳ này chưa có đánh giá Google nào" />;
  return <Table size="small" rowKey={(r) => `${r.page_id}:${r.review_id}`} columns={cols} dataSource={list.data.reviews} pagination={{ pageSize: 20, hideOnSinglePage: true }} />;
}

export function GoogleReviewKpiCard({ period }: { period: Period }) {
  const kpi = useApi<Kpi>(`/pk/google-review/kpi?from=${period.from}&to=${period.to}`);
  if (kpi.error) return <Alert type="error" showIcon message={kpi.error} />;
  const d = kpi.data;
  const staffCols: ColumnsType<StaffRow> = [
    { title: 'Nhân viên', width: 220, render: (_, r) => <span className="pk-sc-who"><UserAvatar userId={r.user_id} name={r.name} size={24} /><span className="pk-sc-clip">{r.name}</span></span> },
    { title: 'Lần xin', dataIndex: 'asks', align: 'right', width: 80 },
    { title: 'Đánh giá về', dataIndex: 'reviews', align: 'right', width: 100 },
    { title: 'Tỉ lệ về', align: 'right', width: 90, render: (_, r) => (r.rate === null ? '—' : `${fmtScore(r.rate)}%`) },
    { title: 'Sao TB', align: 'right', width: 80, render: (_, r) => (r.avgStars === null ? '—' : fmtScore(r.avgStars)) },
    {
      title: 'Điểm đánh giá Google',
      width: 170,
      render: (_, r) => (r.score === null ? <span className="pk-sc-dash" title={`Cần từ ${d?.min_asks ?? 5} lần xin để chấm`}>Chưa đủ lượt xin</span> : <b>{fmtScore(r.score)}</b>),
    },
  ];
  const storeCols: ColumnsType<StoreRow> = [
    { title: 'Cửa hàng', dataIndex: 'name' },
    { title: 'Lần xin', dataIndex: 'asks', align: 'right', width: 80 },
    { title: 'Đánh giá về (tất cả)', dataIndex: 'reviews', align: 'right', width: 150 },
    { title: 'Đã tính cho nhân viên', dataIndex: 'attributed', align: 'right', width: 160 },
    { title: 'Sao TB', align: 'right', width: 80, render: (_, r) => (r.avg_stars === null ? '—' : fmtScore(r.avg_stars)) },
  ];
  return (
    <section className="pk-sc-card">
      <div className="pk-sc-card-head">
        <div>
          <div className="pk-sc-card-title"><Star size={16} weight="fill" aria-hidden /> Đánh giá Google, {fmtPeriod(period)}</div>
          <div className="pk-sc-card-desc">Điểm riêng, không cộng vào điểm tổng ở trên.</div>
        </div>
      </div>
      {!d ? <Skeleton active paragraph={{ rows: 3 }} /> : (
        <>
          {d.staff.length ? <Table size="middle" rowKey="user_id" columns={staffCols} dataSource={d.staff} pagination={false} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có lượt xin đánh giá nào trong kỳ" />}
          {d.team && d.stores.length > 0 && (
            <>
              <div className="pk-sc-group-head" style={{ marginTop: 16 }}><b>Theo cửa hàng</b></div>
              <Table size="small" rowKey="page_id" columns={storeCols} dataSource={d.stores} pagination={false} />
            </>
          )}
          {d.team && (
            <Collapse
              ghost style={{ marginTop: 8 }}
              items={[{ key: 'r', label: `Đánh giá về trong kỳ${d.can_edit ? ' và người được tính' : ''}`, children: <Reviews period={period} staff={d.staff} canEdit={d.can_edit} onChanged={kpi.reload} /> }]}
            />
          )}
          <ul className="pk-sc-ul" style={{ marginTop: 8 }}>
            <li><b>Lần xin</b>: số lần nhân viên gửi tin có link đánh giá của cửa hàng (một khách tính một lần mỗi 24 giờ). <b>Đánh giá về</b>: đánh giá Google mới ghép được cho người đó, theo tên khách trùng người được xin hoặc lời đánh giá nhắc tên nhân viên. Tên không khớp rõ thì để "Chưa rõ", Quản lý chỉnh tay được.</li>
            <li><b>Điểm đánh giá Google</b> (0 đến 100) = 50% tỉ lệ về (so với người cao nhất cùng cửa hàng) + 50% sao trung bình (1 sao = 0, 5 sao = 100). Dưới {d.min_asks} lần xin thì chưa chấm. Đã xin đủ mà chưa có đánh giá nào về thì điểm là 0.</li>
          </ul>
        </>
      )}
    </section>
  );
}
