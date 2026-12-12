// Chi tiết một người trong lượt chấm: theo ngày, theo giờ (giờ không có người trả lời), từng hội thoại mẫu kèm điểm từng tiêu chí và câu trích, lỗi nặng.
import { Alert, Collapse, Drawer, Empty, Skeleton, Table, Tabs, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Link } from 'react-router-dom';
import { useApi } from '../../api';
import { UserAvatar } from '../user-avatar';
import { CRITERIA, GROUP_LABEL, PART_LABEL } from './criteria';
import { fmtDay } from './period';
import { fmtScore } from './rank';
import type { Detail, Sample, ScoreResponse } from './types';

const SHIFT_HOURS = Array.from({ length: 14 }, (_, i) => i + 8); // 08:00 đến 21:59, giờ trực mặc định

function DayTable({ rows }: { rows: Detail['theo_ngay'] }) {
  const cols: ColumnsType<Detail['theo_ngay'][number]> = [
    { title: 'Ngày', dataIndex: 'ngay', render: (d: string) => fmtDay(d) },
    { title: 'Lượt trả lời', dataIndex: 'luot_tra_loi', align: 'right' },
    { title: 'Tin gửi', dataIndex: 'tin_gui', align: 'right' },
    { title: 'Trung vị (phút)', dataIndex: 'phan_hoi_trung_vi_phut', align: 'right', render: (v: number | null) => fmtScore(v) },
    { title: 'Đạt mục tiêu', dataIndex: 'ti_le_dat_muc_tieu', align: 'right', render: (v: number | null) => (v === null ? '—' : `${fmtScore(v)}%`) },
    { title: 'Điểm tốc độ', dataIndex: 'diem_toc_do', align: 'right', render: (v: number | null) => fmtScore(v) },
    { title: 'Đơn chốt', dataIndex: 'so_don', align: 'right', render: (v: number | undefined) => v ?? '—' },
    { title: 'Doanh thu (đ)', dataIndex: 'doanh_thu_vnd', align: 'right', render: (v: number | undefined) => (v === undefined ? '—' : v.toLocaleString('vi-VN')) },
  ];
  return <Table size="small" rowKey="ngay" columns={cols} dataSource={rows} pagination={false} locale={{ emptyText: 'Không có lượt trả lời trong kỳ' }} />;
}

function HourTable({ rows, hasShift }: { rows: Detail['theo_gio']; hasShift: boolean }) {
  const byHour = new Map(rows.map((r) => [r.gio, r]));
  const hours = [...new Set([...SHIFT_HOURS, ...rows.map((r) => r.gio)])].sort((a, b) => a - b);
  const data = hours.map((h) => ({ gio: h, row: byHour.get(h) ?? null }));
  const cols: ColumnsType<(typeof data)[number]> = [
    { title: 'Giờ', dataIndex: 'gio', render: (h: number) => `${String(h).padStart(2, '0')}:00` },
    { title: 'Lượt trả lời', align: 'right', render: (_, r) => r.row?.luot_tra_loi ?? 0 },
    { title: 'Tin gửi', align: 'right', render: (_, r) => r.row?.tin_gui ?? 0 },
    { title: 'Trung vị (phút)', align: 'right', render: (_, r) => fmtScore(r.row?.phan_hoi_trung_vi_phut) },
    { title: 'Ghi chú', render: (_, r) => (r.row || !SHIFT_HOURS.includes(r.gio) ? '' : <span className="pk-sc-gap">người này không trả lời giờ này</span>) },
  ];
  return (
    <>
      {hasShift && <div className="pk-sc-note">Giờ trả lời tính theo lúc nhân viên gửi tin. Dòng "không trả lời giờ này" là giờ trực mặc định mà người này không có tin nào trong kỳ; giờ hở của cả nhóm xem ở bảng trên trang.</div>}
      <Table size="small" rowKey="gio" columns={cols} dataSource={data} pagination={false} />
    </>
  );
}

function SampleBody({ s }: { s: Sample }) {
  const r = s.result;
  if (!r) return <Alert type="warning" showIcon message={`Mẫu này chưa chấm được${s.ai_error ? ` (AI lỗi: ${s.ai_error})` : ' (AI lỗi hoặc không trả lời đúng mẫu)'}. Không tính vào điểm chất lượng.`} />;
  const rows = CRITERIA.map((c) => ({ ...c, res: r.criteria[c.key] }));
  return (
    <div className="pk-sc-sample">
      {r.major_errors.length > 0 && (
        <Alert
          type="error"
          showIcon
          message="Lỗi nặng: hội thoại này 0 điểm"
          description={<ul className="pk-sc-ul">{r.major_errors.map((m, i) => <li key={i}><b>{m.label}</b>: "{m.quote}"</li>)}</ul>}
        />
      )}
      <Table
        size="small"
        rowKey="key"
        pagination={false}
        dataSource={rows}
        columns={[
          { title: 'Nhóm', dataIndex: 'group', width: 130, render: (g: string) => GROUP_LABEL[g] ?? g },
          { title: 'Tiêu chí', dataIndex: 'label', width: 170 },
          { title: 'Điểm', width: 70, align: 'right', render: (_, x) => (x.res?.score === null || x.res === undefined ? <span className="pk-sc-dash">—</span> : `${x.res.score}/5`) },
          { title: 'Câu trích làm bằng chứng', render: (_, x) => (x.res?.quote ? <span className={x.res.verified ? '' : 'pk-sc-dash'}>"{x.res.quote}"{x.res.verified ? '' : ' (không thấy trong hội thoại, không tính)'}</span> : '') },
        ]}
      />
      <div className="pk-sc-note">Dấu "—" là không áp dụng trong hội thoại này hoặc không có câu trích; tiêu chí đó bị bỏ ra khỏi phép tính.</div>
      {r.best_quote && <p className="pk-sc-p"><b>Câu hay nhất:</b> "{r.best_quote}"</p>}
      {r.fix.quote && (
        <p className="pk-sc-p">
          <b>Câu cần sửa nhất:</b> "{r.fix.quote}"{r.fix.rewrite ? <><br /><b>Nên viết:</b> "{r.fix.rewrite}"</> : null}
        </p>
      )}
      {r.to_check && <p className="pk-sc-p"><b>Cần người kiểm lại (giá, chính sách):</b> {r.to_check}</p>}
      {s.page_id && <Link to={`/p/${s.page_id}?c=${s.conv}`}>Mở hội thoại</Link>}
    </div>
  );
}

function Samples({ rows }: { rows: Sample[] }) {
  if (!rows.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có hội thoại mẫu trong kỳ" />;
  return (
    <Collapse
      size="small"
      items={rows.map((s) => ({
        key: s.n,
        label: (
          <span className="pk-sc-sample-head">
            <b>Mẫu {s.n}</b> · {s.shop} · {s.platform} · {s.date} · <b>{s.result ? `${fmtScore(s.result.score)} điểm` : 'chưa chấm được'}</b>
            {s.wait_min !== null && <> · chờ lâu nhất {fmtScore(s.wait_min)} phút</>}
            {s.result && s.result.major_errors.length > 0 && <Tag color="red" style={{ marginLeft: 8 }}>Lỗi nặng</Tag>}
          </span>
        ),
        children: <SampleBody s={s} />,
      }))}
    />
  );
}

interface Props {
  runId: number;
  scoreId: number | null;
  onClose: () => void;
}

export function ScoreDetail({ runId, scoreId, onClose }: Props) {
  const st = useApi<ScoreResponse>(scoreId === null ? null : `/pk/scoring/runs/${runId}/scores/${scoreId}`);
  const sc = st.data?.score;
  const d = sc?.detail;
  const notes = st.data?.notes;
  const person = sc?.kind === 'staff';
  const majors = d?.chat_luong.loi_nang ?? 0;
  const missing = (d?.chua_cham ?? []).map((k) => PART_LABEL[k] ?? k);
  return (
    <Drawer
      open={scoreId !== null}
      onClose={onClose}
      width={780}
      destroyOnClose
      title={sc ? <span className="pk-sc-who">{sc.kind === 'staff' && <UserAvatar userId={sc.user_id} name={sc.label} size={28} />}<span>{sc.label}</span></span> : 'Chi tiết'}
    >
      {st.error && !sc && <Alert type="error" showIcon message={st.error} />}
      {!sc && !st.error && <Skeleton active paragraph={{ rows: 8 }} />}
      {sc && d && (
        <div className="pk-sc-detail">
          <div className="pk-sc-chips">
            <div><span>Điểm tổng</span><b>{person ? fmtScore(sc.total_score) : '—'}</b></div>
            <div><span>Tốc độ</span><b>{fmtScore(sc.speed_score)}</b></div>
            <div><span>Chất lượng</span><b>{fmtScore(sc.quality_score)}</b><small>{d.chat_luong.so_mau} mẫu</small></div>
            <div><span>Doanh thu</span><b>—</b></div>
            <div><span>Lượt trả lời</span><b>{sc.turns}</b></div>
            <div><span>Trung vị (phút)</span><b>{fmtScore(d.do.phan_hoi_trung_vi_phut)}</b></div>
          </div>
          {person && !sc.ranked && notes && (
            <Alert type="info" showIcon message={`Chưa xếp hạng: cần từ ${notes.min_turns_to_rank} lượt trả lời và ${notes.min_samples_to_rank} mẫu đã chấm. Con số vẫn hiện để tham khảo.`} />
          )}
          {person && missing.length > 0 && <Alert type="info" showIcon message={`Điểm tổng chỉ tính trên phần đã có. Chưa có: ${missing.join(', ')}. Trọng số được chia lại trên phần còn lại.`} />}
          {majors > 0 && <Alert type="error" showIcon message={`${majors} hội thoại mẫu có lỗi nặng (0 điểm). Xem ở tab Hội thoại mẫu.`} />}
          <Tabs
            items={[
              { key: 'day', label: 'Theo ngày', children: <DayTable rows={d.theo_ngay} /> },
              { key: 'hour', label: 'Theo giờ', children: <HourTable rows={d.theo_gio} hasShift={person} /> },
              ...(person ? [{ key: 'samples', label: `Hội thoại mẫu (${d.mau.length})`, children: <Samples rows={d.mau} /> }] : []),
            ]}
          />
        </div>
      )}
    </Drawer>
  );
}
