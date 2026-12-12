// Tab Up AOV: gợi ý upsell, cross-sell và CTKM sau khi duyệt đơn. Bốn phần (cuối cùng là quy tắc ghi nhận doanh số, gọn lại cho tới khi bấm mở):
// - Ô số chung: lần gợi ý hiện, lần chèn lời mời, số đơn được ghi nhận, doanh số gia tăng.
// - Theo nhân viên: doanh số ghi nhận tách theo upsell, cross-sell, CTKM (căn cứ đánh giá và tính hoa hồng) cùng số lần hiện, lần chèn.
// - Dòng hàng được ghi nhận: từng dòng của từng đơn, để nhân viên và quản lý đối chiếu.
// Doanh số tính cho người đã bấm "Chèn lời mời" hoặc "Thêm vào đơn", khi một đơn duyệt sau đó của cùng hội thoại có đúng sản phẩm đó.
import { Button } from 'antd';
import { useState } from 'react';
import { DataTable, type Col } from './data-table';
import { fmtDateTime } from './format';
import { useStat } from './stat-context';
import type { UpsellCounts, UpsellResponse } from './types';
import { UserAvatar } from '../user-avatar';
import { Card, n, StaffFilter, StatCell } from './ui';
import { UpAovRules } from '../up-aov-rules';

/** Số liệu của một dòng bảng (kiểu ô của bảng là chữ hoặc số) */
const row = (c: UpsellCounts) => ({ ...c });
const money = (v: number): string => `${n(v)} đ`;
const ITEM_TEXT: Record<'upsell' | 'cross_sell' | 'promo', string> = { upsell: 'Upsell', cross_sell: 'Cross-sell', promo: 'CTKM' };
const SOURCE_TEXT: Record<'order' | 'sapo_edit', string> = { order: 'Đơn mới', sapo_edit: 'Thêm trên Sapo' };

const COUNT_COLS: Col[] = [
  { key: 'total_vnd', title: 'Doanh số gia tăng (đ)', kind: 'num', width: 170 },
  { key: 'orders', title: 'Đơn được ghi nhận', kind: 'num', width: 140 },
  { key: 'upsell_vnd', title: 'Upsell (đ)', kind: 'num', width: 130 },
  { key: 'upsell_orders', title: 'Đơn upsell', kind: 'num', width: 100, hiddenByDefault: true },
  { key: 'cross_vnd', title: 'Cross-sell (đ)', kind: 'num', width: 130 },
  { key: 'cross_orders', title: 'Đơn cross-sell', kind: 'num', width: 120, hiddenByDefault: true },
  { key: 'promo_vnd', title: 'CTKM (đ)', kind: 'num', width: 130 },
  { key: 'promo_orders', title: 'Đơn CTKM', kind: 'num', width: 100, hiddenByDefault: true },
  { key: 'shown', title: 'Lần gợi ý hiện', kind: 'num', width: 120 },
  { key: 'inserted', title: 'Lần chèn lời mời', kind: 'num', width: 130 },
];

const WIN_COLS: Col[] = [
  { key: 'when', title: 'Đơn duyệt lúc', kind: 'text', locked: true, width: 150 },
  { key: 'name', title: 'Nhân viên', kind: 'text', width: 160, align: 'left' },
  { key: 'order_name', title: 'Đơn', kind: 'text', width: 120, align: 'left', emptyHint: false },
  { key: 'item', title: 'Loại', kind: 'text', width: 100, align: 'left' },
  { key: 'title', title: 'Sản phẩm', kind: 'text', width: 280, align: 'left' },
  { key: 'qty', title: 'Số lượng', kind: 'num', width: 90 },
  { key: 'amount_vnd', title: 'Tiền hàng ghi nhận (đ)', kind: 'num', width: 170 },
  { key: 'base_vnd', title: 'Đã trừ sản phẩm cũ (đ)', kind: 'num', width: 170 },
  { key: 'source', title: 'Cách ghi nhận', kind: 'text', width: 130, align: 'left' },
  { key: 'promo_name', title: 'CTKM đã giới thiệu', kind: 'text', width: 220, align: 'left', emptyHint: false, hiddenByDefault: true },
];

export function UpsellTab() {
  const [rulesOpen, setRulesOpen] = useState(false);
  const [staff, setStaff] = useState<number | undefined>();
  const st = useStat<UpsellResponse>('upsell', { user_ids: staff });
  const d = st.data;
  const t = d?.data.total;
  const days = d?.attribution_days ?? 7;
  const total = t ? { ...row(t), name: 'Tổng', key: 'total' } : undefined;
  const staffCols: Col[] = [
    { key: 'name', title: 'Nhân viên', kind: 'text', locked: true, width: 190, render: (r) => (r.key === 'total' ? 'Tổng' : (
      <span className="pk-st-who"><UserAvatar userId={Number(r.key)} name={String(r.name)} size={20} noPhoto={Number(r.key) <= 0} /><span className="pk-clip">{String(r.name)}</span></span>
    )) },
    ...COUNT_COLS,
  ];
  const empty = st.error ?? 'Chưa có số liệu trong kỳ này';
  return (
    <div className="pk-st-grid">
      {d?.self_only && <span className="pk-st-note">Bạn chỉ thấy số của mình.</span>}
      <Card
        title="Up AOV sau khi duyệt đơn"
        desc={`Doanh số gia tăng là tiền hàng khách mua thêm trong ${days} ngày sau khi nhân viên chèn lời mời hoặc bấm Thêm vào đơn, tính theo ngày đơn được duyệt. Cách tính đầy đủ ở mục Quy tắc bên dưới.`}
      >
        <div className="pk-st-cells four">
          <StatCell label="Doanh số gia tăng" value={t ? money(t.total_vnd) : '—'} hint="Tổng tiền hàng ghi nhận từ upsell, cross-sell và CTKM"
            spark={t && <div className="pk-st-note">Upsell {money(t.upsell_vnd)} · Cross-sell {money(t.cross_vnd)} · CTKM {money(t.promo_vnd)}</div>} />
          <StatCell label="Đơn được ghi nhận" value={t ? n(t.orders) : '—'} hint="Số đơn có ít nhất một sản phẩm được ghi nhận"
            spark={t && <div className="pk-st-note">Upsell {n(t.upsell_orders)} · Cross-sell {n(t.cross_orders)} · CTKM {n(t.promo_orders)}</div>} />
          <StatCell label="Lần chèn lời mời" value={t ? n(t.inserted) : '—'} hint="Số lần nhân viên đưa câu mời vào ô trả lời (chưa chắc đã gửi). Một thẻ có thể chèn nhiều câu: từng sản phẩm và CTKM." />
          <StatCell label="Lần gợi ý hiện" value={t ? n(t.shown) : '—'} hint="Mỗi đơn đã duyệt có hiện thẻ gợi ý tính một lần, cho người mở hội thoại đầu tiên sau khi duyệt" />
        </div>
      </Card>
      <DataTable
        title="Theo nhân viên"
        desc="Doanh số tính cho người đã chèn lời mời gần nhất trước khi khách mua. Upsell chỉ tính phần chênh so với sản phẩm khách đã đặt."
        name="up-aov-theo-nhan-vien"
        loading={st.loading}
        columns={staffCols}
        rows={(d?.data.byStaff ?? []).map((s) => ({ ...row(s), key: String(s.staff), name: s.name }))}
        total={total}
        controls={<StaffFilter options={d?.staff ?? []} value={staff} onChange={setStaff} disabled={d?.self_only} />}
        emptyText={empty}
      />
      <DataTable
        title="Dòng hàng được ghi nhận"
        desc={d && d.wins_more > 0 ? `Hiện ${n(d.wins.length)} dòng mới nhất, còn ${n(d.wins_more)} dòng cũ hơn trong kỳ. Thu hẹp khoảng ngày để xem đủ.` : 'Từng sản phẩm của từng đơn được tính, để đối chiếu với đơn trên Sapo.'}
        name="up-aov-dong-hang"
        loading={st.loading}
        columns={WIN_COLS}
        rows={(d?.wins ?? []).map((w) => ({ key: String(w.id), when: fmtDateTime(w.at), name: w.name, order_name: w.order_name, item: ITEM_TEXT[w.item], title: w.title, qty: w.qty, amount_vnd: w.amount_vnd, base_vnd: w.item === 'upsell' ? w.base_vnd : null, source: SOURCE_TEXT[w.source], promo_name: w.promo_name }))}
        registerDownload={false}
        emptyText={st.error ?? 'Chưa có đơn nào được ghi nhận trong kỳ này'}
      />
      <DataTable
        title="Theo ngày"
        name="up-aov-theo-ngay"
        loading={st.loading}
        columns={[{ key: 'key', title: 'Ngày', kind: 'date', locked: true, width: 130 }, ...COUNT_COLS]}
        rows={(d?.data.byDay ?? []).map((r) => ({ ...row(r), key: r.day }))}
        total={total}
        registerDownload={false}
        emptyText={empty}
      />
      <Card
        title="Quy tắc ghi nhận doanh số"
        desc="Áp dụng cho mọi nhân viên. Nhân viên xem lại quy tắc này ở biểu tượng chữ i trên thẻ gợi ý trong khung chat."
        extra={<Button size="small" aria-expanded={rulesOpen} onClick={() => setRulesOpen((o) => !o)}>{rulesOpen ? 'Thu gọn' : 'Xem quy tắc'}</Button>}
      >
        {rulesOpen ? <UpAovRules days={days} /> : <div className="pk-st-note">Quy tắc cho biết ai được tính, khi nào được tính và cách tính tiền. Bấm Xem quy tắc để mở.</div>}
      </Card>
    </div>
  );
}
