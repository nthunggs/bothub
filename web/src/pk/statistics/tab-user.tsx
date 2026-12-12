// Tab Nhân viên: Top 5 phản hồi nhanh nhất, tỉ lệ phản hồi (vành khuyên), bảng chi tiết hai tab Nhân viên / Thời gian.
import { Tabs } from 'antd';
import { useState, type ReactNode } from 'react';
import { Donut, HBars, SOFT_COLORS } from './charts';
import { DataTable, type Col } from './data-table';
import { fmtDuration, fmtRatio } from './format';
import { useStat } from './stat-context';
import type { Mode, UserResponse } from './types';
import { UserAvatar } from '../user-avatar';
import { Card, Loadable, ModeSwitch, StaffFilter, n } from './ui';

const STAT_COLS = (first: Col): Col[] => [
  first,
  { key: 'msgFromComment', title: 'T.nhắn từ b.luận', kind: 'num', width: 130, unsupported: true },
  { key: 'comments', title: 'Bình luận', kind: 'num' },
  { key: 'commentSessions', title: 'Phiên tr.lời b.luận', kind: 'num', width: 140 },
  { key: 'messages', title: 'Tin nhắn', kind: 'num' },
  { key: 'messageSessions', title: 'Phiên t.lời t.nhắn', kind: 'num', width: 140 },
  { key: 'avgRespMs', title: 'Th.gian ph.hồi TB', kind: 'dur', width: 140 },
  { key: 'phonesBrought', title: 'SĐT mang về', kind: 'num' },
  { key: 'orders', title: 'Số đơn chốt', kind: 'num' },
  { key: 'replyRatio', title: 'T.lệ ph.hồi', kind: 'pct' },
];

export function UserTab() {
  const [staff, setStaff] = useState<number | undefined>();
  const [view, setView] = useState<'staff' | 'time'>('staff');
  const [mode, setMode] = useState<Mode>('day');
  const st = useStat<UserResponse>('user', { user_ids: staff, mode });
  const d = st.data;
  const name = (id: number): string => d?.data.names[String(id)] ?? `#${id}`;
  const who = (id: number, text: string = name(id)): ReactNode => (
    <span className="pk-st-who"><UserAvatar userId={id} name={text} size={20} noPhoto={id <= 0} /><span className="pk-clip">{text}</span></span>
  );
  const staffRows = (d?.data.byStaff ?? []).map((s) => ({ ...s, key: String(s.staff), name: name(s.staff) }));
  const total = d ? { ...d.data.total, replyRatio: null, name: 'Tổng', key: 'total' } : undefined;
  const cols = view === 'staff' ? STAT_COLS({ key: 'name', title: 'Nhân viên', kind: 'text', locked: true, width: 190, render: (r) => (r.key === 'total' ? 'Tổng' : who(Number(r.key), String(r.name))) }) : STAT_COLS({ key: 'key', title: 'Thời gian', kind: 'date', locked: true, width: 130 });
  return (
    <div className="pk-st-grid">
      {d?.self_only && (
        <span className="pk-st-note">
          Bạn chỉ thấy số của mình
          {d.team_avg_resp_ms !== null ? ` · phản hồi trung bình của nhóm: ${fmtDuration(d.team_avg_resp_ms)}` : ''}.
        </span>
      )}
      {d?.data.byStaff.some((s) => s.staff === 0 || s.staff === -1) && (
        <span className="pk-st-note">
          “Trả lời ngoài botHub” là tin nhân viên gửi từ app của sàn hoặc công cụ khác (Sapo Chat…); botHub không biết ai gửi nên gom chung một dòng. “Tin tự động” là thẻ do sàn tự gửi (voucher, mời đánh giá, vận chuyển), tin tự động của Meta, lời chào gửi trước khi khách nhắn và tin trả lời đến trong 10 giây sau tin khách (trừ tin gửi từ công cụ khác như Sapo Chat); không tính vào phiên, thời gian phản hồi và lượt tương tác.
        </span>
      )}
      <span className="pk-st-note">Số đơn chốt: đơn nhân viên bấm duyệt tạo lên Sapo từ hội thoại botHub, tính cho người duyệt theo ngày duyệt; đơn tạo thẳng trên Sapo không tính.</span>
      <div className="pk-st-row">
        <Card title="Top 5 nhân viên phản hồi nhanh nhất" className="pk-st-col-1">
          <Loadable state={st} height={200}>
            {(r) => (
              <HBars
                items={r.data.top5Fastest.map((s) => ({ label: who(s.staff), value: s.avgRespMs, text: fmtDuration(s.avgRespMs), color: '#d6e4ff' }))}
                empty="Chưa ai có từ 20 phiên trả lời trong kỳ"
              />
            )}
          </Loadable>
          <div className="pk-st-note">Chỉ tính trong giờ làm việc của gian (Cài đặt chung). Chỉ xếp hạng người có từ 20 phiên trả lời trong kỳ. Tin cũ nhập về khi nối gian: thời gian phản hồi tính từ lúc botHub nhận được tin; lần trả lời đã có từ trước lúc nhập vẫn đếm là một phiên nhưng không tính thời gian.</div>
        </Card>
        <Card title="Tỉ lệ phản hồi theo nhân viên" className="pk-st-col-1">
          <Loadable state={st} height={200}>
            {(r) => {
              const items = r.data.byStaff.filter((s) => s.replyRatio).map((s, i) => ({ label: name(s.staff), staff: s.staff, value: s.replyRatio ?? 0, color: SOFT_COLORS[i % SOFT_COLORS.length]! }));
              return items.length ? (
                <div className="pk-st-donut-row">
                  <Donut items={items} center={<span className="pk-st-donut-num">{n(r.data.total.messages + r.data.total.comments)}<small>phản hồi</small></span>} />
                  <ul className="pk-st-donut-legend">
                    {items.map((i) => (
                      <li key={i.label}>
                        <i style={{ background: i.color }} />
                        <UserAvatar userId={i.staff} name={i.label} size={20} noPhoto={i.staff <= 0} />
                        {i.label}
                        <b>{fmtRatio(i.value)}</b>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="pk-st-chart-empty static">Không có số liệu</div>
              );
            }}
          </Loadable>
        </Card>
      </div>
      <DataTable
        title={
          <Tabs
            size="small"
            activeKey={view}
            onChange={(k) => setView(k as 'staff' | 'time')}
            items={[
              { key: 'staff', label: 'Nhân viên' },
              { key: 'time', label: 'Thời gian' },
            ]}
          />
        }
        name={view === 'staff' ? 'thong-ke-nhan-vien' : 'thong-ke-nhan-vien-theo-thoi-gian'}
        loading={st.loading}
        columns={cols}
        rows={view === 'staff' ? staffRows : (d?.data.byTime ?? []).map((r) => ({ ...r }))}
        total={total}
        controls={
          <>
            {view === 'time' ? <ModeSwitch<Mode> value={mode} onChange={setMode} options={[{ value: 'day', label: 'Theo ngày' }, { value: 'hour', label: 'Theo giờ' }]} /> : null}
            <StaffFilter options={d?.staff ?? []} value={staff} onChange={setStaff} disabled={d?.self_only} />
          </>
        }
      />
    </div>
  );
}
