// Tab Trang: biểu đồ bình luận và tin nhắn, 4 ô số có % so kỳ trước, bảng chi tiết Theo ngày / Theo giờ.
import { useState } from 'react';
import { ArrowsClockwise, ChatCircleDots, Phone, UserPlus } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { LegendBottom, LineBarChart } from './charts';
import { DataTable, type Col } from './data-table';
import { fmtBucket } from './format';
import { useStat } from './stat-context';
import type { Mode, PageCols, PageResponse } from './types';
import { Card, Change, Loadable, ModeSwitch, n } from './ui';

const COLUMNS: Col[] = [
  { key: 'key', title: 'Thời gian', kind: 'date', locked: true, width: 120 },
  { key: 'newCust', title: 'Khách mới', kind: 'num' },
  { key: 'phoneDay', title: 'SĐT trong ngày', kind: 'num' },
  { key: 'phoneNew', title: 'SĐT mới', kind: 'num' },
  { key: 'custComments', title: 'Bình luận bởi KH', kind: 'num' },
  { key: 'custMessages', title: 'Tin nhắn bởi KH', kind: 'num' },
  { key: 'pageComments', title: 'Bình luận bởi trang', kind: 'num', width: 112 },
  { key: 'pageMessages', title: 'Tin nhắn bởi trang', kind: 'num', width: 112 },
  { key: 'newMsgConv', title: 'H.thoại tin nhắn mới', kind: 'num' },
  { key: 'returning', title: 'Khách cũ nhắn tin lại', kind: 'num' },
  { key: 'webLogin', title: 'Khách web (có login)', kind: 'num', unsupported: true },
  { key: 'webGuest', title: 'Khách web (k login)', kind: 'num', unsupported: true },
  { key: 'orders', title: 'Số đơn chốt', kind: 'num' },
  { key: 'ordersPerNew', title: 'Đơn chốt / KH mới', kind: 'pct', unsupported: true },
  { key: 'ordersPerPhone', title: 'Đơn chốt / SĐT tr.ngày', kind: 'pct', unsupported: true },
  { key: 'phonePerNew', title: 'SĐT mới / KH mới', kind: 'pct' },
];

const withRatio = (r: Record<PageCols, number> & { key?: string }) => ({ ...r, phonePerNew: r.newCust ? r.phoneNew / r.newCust : null });

/** Ô tỉ lệ 256×86 (trắng, bo 8, đệm 16): biểu tượng trái, số 20, nhãn 14 #344054, % so kỳ trước. */
function Ratio({ icon, bg, label, cur, prev }: { icon: ReactNode; bg: string; label: string; cur: number; prev: number }) {
  return (
    <div className="pk-st-ratio">
      <span className="pk-st-kpi-ico" style={{ background: bg, width: 44, height: 44 }}>{icon}</span>
      <div>
        <div className="pk-st-ratio-num">{n(cur)} <Change cur={cur} prev={prev} /></div>
        <div className="pk-st-ratio-label">{label}</div>
      </div>
    </div>
  );
}

export function PageTab() {
  const [mode, setMode] = useState<Mode>('day');
  // Biểu đồ và 4 ô số luôn theo ngày; chỉ bảng đổi theo ngày/giờ (theo giờ mới tải thêm)
  const chart = useStat<PageResponse>('page', { mode: 'day' });
  const hourly = useStat<PageResponse>('page', { mode: 'hour' }, mode === 'hour');
  const st = mode === 'hour' ? hourly : chart;
  return (
    <div className="pk-st-grid">
      <Loadable state={chart} height={260}>
        {(d) => (
          <div className="pk-st-grid">
            <Card title="Tổng quan về trang" desc="Thống kê tin nhắn và bình luận của trang">
              <LineBarChart
                labels={d.data.rows.map((r) => r.key)}
                fmtLabel={(k) => fmtBucket(k).slice(0, 5)}
                series={[
                  { name: 'Số bình luận', color: '#f759ab', values: d.data.rows.map((r) => r.custComments) },
                  { name: 'Số tin nhắn', color: '#1890ff', values: d.data.rows.map((r) => r.custMessages) },
                ]}
              />
              <LegendBottom items={[{ name: 'Số bình luận', color: '#f759ab' }, { name: 'Số tin nhắn', color: '#1890ff' }]} />
            </Card>
            <div className="pk-st-ratios">
              <Ratio icon={<Phone size={22} color="#12b76a" weight="fill" />} bg="#ecfdf3" label="SĐT mới" cur={d.data.total.phoneNew} prev={d.prev.phoneNew} />
              <Ratio icon={<ArrowsClockwise size={22} color="#1677ff" weight="bold" />} bg="#e6f4ff" label="KH cũ TT qua tin nhắn" cur={d.data.total.returning} prev={d.prev.returning} />
              <Ratio icon={<UserPlus size={22} color="#fa8c16" weight="fill" />} bg="#fff7e6" label="Khách mới" cur={d.data.total.newCust} prev={d.prev.newCust} />
              <Ratio icon={<ChatCircleDots size={22} color="#9254de" weight="fill" />} bg="#f9f0ff" label="H.thoại tin nhắn mới" cur={d.data.total.newMsgConv} prev={d.prev.newMsgConv} />
            </div>
          </div>
        )}
      </Loadable>
      <DataTable
        title="Thống kê chi tiết"
        desc="Thống kê chi tiết tin nhắn, bình luận và khách hàng của trang. Số đơn chốt: đơn nhân viên bấm duyệt tạo lên Sapo từ hội thoại botHub, tính cho người duyệt theo ngày duyệt; đơn tạo thẳng trên Sapo không tính."
        name="thong-ke-trang"
        loading={st.loading}
        columns={COLUMNS}
        rows={(st.data?.data.rows ?? []).map(withRatio)}
        total={st.data ? withRatio(st.data.data.total) : undefined}
        controls={
          <ModeSwitch<Mode> value={mode} onChange={setMode} options={[{ value: 'day', label: 'Theo ngày' }, { value: 'hour', label: 'Theo giờ' }]} />
        }
      />
    </div>
  );
}
