// Tab Tổng đài: botHub chưa nối tổng đài nên giữ đúng bố cục Pancake ở trạng thái trống, không gọi máy chủ, không có số giả.
import { Select } from 'antd';
import { DataTable, type Col } from './data-table';
import { Card, StatCell, Unsupported } from './ui';

const CALL_CENTER_NOTE = 'botHub chưa nối tổng đài. Khi có tổng đài (vd Stringee, 3CX) sẽ hiện cuộc gọi ở đây.';

const dash = (cols: [string, string][]): Col[] => cols.map(([key, title], i) => ({ key, title, kind: i === 0 ? 'text' : 'num', locked: i === 0, width: i === 0 ? 150 : 130, unsupported: i > 0 }));

export function CallCenterTab() {
  return (
    <div className="pk-st-grid">
      <div className="pk-st-filterbar">
        <Select disabled className="pk-st-filter" placeholder="Gói cước SIP" options={[]} />
        <span className="pk-st-note">{CALL_CENTER_NOTE}</span>
      </div>
      <Card title="Cuộc gọi theo thời gian">
        <Unsupported text={CALL_CENTER_NOTE} />
      </Card>
      <div className="pk-st-row">
        <Card title="Tổng cuộc gọi" className="pk-st-col-1">
          <div className="pk-st-cells two">
            <StatCell label="Gọi đến" value="—" />
            <StatCell label="Gọi đi" value="—" />
            <StatCell label="Gọi đến thành công" value="—" />
            <StatCell label="Gọi đi thành công" value="—" />
          </div>
        </Card>
        <Card title="Thời gian đàm thoại" className="pk-st-col-1">
          <div className="pk-st-cells two">
            <StatCell label="Gọi đến" value="—" />
            <StatCell label="Gọi đi" value="—" />
            <StatCell label="Gọi đến trung bình" value="—" />
            <StatCell label="Gọi đi trung bình" value="—" />
          </div>
        </Card>
      </div>
      <div className="pk-st-row">
        <Card title="Tỉ lệ cuộc gọi thành công theo nhân viên" className="pk-st-col-1">
          <Unsupported text={CALL_CENTER_NOTE} />
        </Card>
        <Card title="Top 5 nhân viên gọi thành công" className="pk-st-col-1">
          <Unsupported text={CALL_CENTER_NOTE} />
        </Card>
      </div>
      <DataTable
        title="Thống kê chi tiết"
        name="thong-ke-tong-dai"
        registerDownload={false}
        columns={dash([['key', 'Nhân viên'], ['in', 'Cuộc gọi đến'], ['inPhones', 'Số lượng SĐT gọi đến'], ['out', 'Cuộc gọi đi'], ['success', 'Gọi thành công'], ['talk', 'Thời gian đàm thoại'], ['rate', 'Tỉ lệ đơn chốt / gọi đi thành công']])}
        rows={[]}
        emptyText={CALL_CENTER_NOTE}
      />
    </div>
  );
}
