// Tab Tương tác: khối "Tương Tác khách hàng" (nửa vòng tròn), bảng Theo thời gian / Theo nhân viên.
import { Tabs } from 'antd';
import { useState } from 'react';
import { Donut, SERIES_COLORS } from './charts';
import { DataTable, type Col } from './data-table';
import { useStat } from './stat-context';
import type { EngagementResponse, Mode } from './types';
import { Card, Loadable, StaffFilter, StatCell, n, ModeSwitch } from './ui';

const COLS = (first: Col): Col[] => [
  first,
  { key: 'oldCust', title: 'KH cũ (1)', kind: 'num' },
  { key: 'newCust', title: 'KH mới (2)', kind: 'num' },
  { key: 'total', title: 'Tổng TT', kind: 'num' },
  { key: 'messages', title: 'Tin nhắn', kind: 'num' },
  { key: 'comments', title: 'Bình luận', kind: 'num' },
  { key: 'newMsgConv', title: 'Hội thoại mới', kind: 'num', width: 120 },
  { key: 'spam', title: 'Báo cáo spam', kind: 'num', width: 120, unsupported: true },
  { key: 'ordersNew', title: 'Đơn KH mới (3)', kind: 'num', width: 130, unsupported: true },
  { key: 'ordersOld', title: 'KH cũ (4)', kind: 'num', unsupported: true },
  { key: 'ordersTotal', title: 'Tổng ĐH', kind: 'num', unsupported: true },
  { key: 'closeRate', title: 'Tỉ lệ CĐ trung bình', kind: 'pct', width: 150, unsupported: true },
  { key: 'closeNew', title: 'CĐ KH mới', kind: 'pct', unsupported: true },
  { key: 'closeOld', title: 'CĐ KH cũ', kind: 'pct', unsupported: true },
];

export function EngagementTab() {
  const [staff, setStaff] = useState<number | undefined>();
  const [view, setView] = useState<'time' | 'staff'>('time');
  const [mode, setMode] = useState<Mode>('day');
  const st = useStat<EngagementResponse>('engagement', { user_ids: staff, mode });
  const d = st.data;
  // Hội thoại mới chưa có nhân viên nào nhắn: thêm một dòng riêng để bảng theo nhân viên cộng lại bằng dòng Tổng
  const staffRows = (d?.data.byStaff ?? []).map((r) => ({ ...r, key: String(r.staff) }));
  if (d && d.data.noStaffNewMsgConv > 0) {
    staffRows.push({ staff: -2, key: 'none', name: 'Chưa có nhân viên nhắn', oldCust: 0, newCust: 0, total: 0, messages: 0, comments: 0, newMsgConv: d.data.noStaffNewMsgConv });
  }
  return (
    <div className="pk-st-grid">
      <div className="pk-st-filterbar">
        <StaffFilter options={d?.staff ?? []} value={staff} onChange={setStaff} disabled={d?.self_only} />
        {d?.self_only && <span className="pk-st-note">Bạn chỉ thấy số của mình.</span>}
      </div>
      <Card title="Tương Tác khách hàng" className="pk-st-engage-card">
        <Loadable state={st} height={200}>
          {(r) => {
            const b = r.data.block;
            const p = r.data.prevBlock;
            return (
              <div className="pk-st-engage">
                <Donut
                  half
                  size={240}
                  thickness={26}
                  items={[
                    { label: 'Khách mới', value: b.newCust, color: SERIES_COLORS[0] },
                    { label: 'Khách cũ', value: b.oldCust, color: SERIES_COLORS[2] },
                  ]}
                  center={
                    <span className="pk-st-donut-num">
                      {n(b.total)}
                      <small>Tổng lượt tương tác</small>
                    </span>
                  }
                />
                <ul className="pk-st-donut-legend">
                  <li><i style={{ background: SERIES_COLORS[0] }} />TT với khách mới<b>{n(b.newCust)}</b></li>
                  <li><i style={{ background: SERIES_COLORS[2] }} />TT với khách cũ<b>{n(b.oldCust)}</b></li>
                </ul>
                <div className="pk-st-cells two">
                  <StatCell label="TT qua tin nhắn" value={n(b.messages)} cur={b.messages} prev={p.messages} />
                  <StatCell label="TT qua bình luận" value={n(b.comments)} cur={b.comments} prev={p.comments} />
                  <StatCell label="Tổng lượt tương tác" value={n(b.total)} cur={b.total} prev={p.total} />
                  <StatCell label="Hội thoại tin nhắn mới" value={n(b.newMsgConv)} cur={b.newMsgConv} prev={p.newMsgConv} />
                </div>
              </div>
            );
          }}
        </Loadable>
        <div className="pk-st-note">Một lượt tương tác tính khi nhân viên là bên nhắn khách đầu tiên trong ngày; mỗi khách một lượt mỗi ngày. Tin tự động (lời chào của quảng cáo, tin máy trả lời) không tính. Hội thoại tin nhắn mới chỉ tính khi khách đã nhắn. Đơn hàng: Chưa hỗ trợ.</div>
      </Card>
      <DataTable
        title={
          <Tabs
            size="small"
            activeKey={view}
            onChange={(k) => setView(k as 'time' | 'staff')}
            items={[
              { key: 'time', label: 'Theo thời gian' },
              { key: 'staff', label: 'Theo nhân viên' },
            ]}
          />
        }
        name={view === 'time' ? 'thong-ke-tuong-tac-theo-thoi-gian' : 'thong-ke-tuong-tac-theo-nhan-vien'}
        loading={st.loading}
        columns={view === 'time' ? COLS({ key: 'key', title: 'Thời gian', kind: 'date', locked: true, width: 130 }) : COLS({ key: 'name', title: 'Nhân viên', kind: 'text', locked: true, width: 170 })}
        rows={view === 'time' ? (d?.data.byTime ?? []).map((r) => ({ ...r })) : staffRows}
        total={d ? { ...d.data.total, key: 'total', name: 'Tổng' } : undefined}
        controls={
          view === 'time' ? (
            <ModeSwitch<Mode> value={mode} onChange={setMode} options={[{ value: 'day', label: 'Theo ngày' }, { value: 'hour', label: 'Theo giờ' }]} />
          ) : undefined
        }
      />
    </div>
  );
}
