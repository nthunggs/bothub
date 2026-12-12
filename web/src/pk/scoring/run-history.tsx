// Thẻ "Lịch sử chấm": mọi lượt chấm đã lưu của nhóm gian đang xem, bấm "Xem" để mở lại đúng lượt đó.
import { Button, Empty, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useMemo } from 'react';
import { fmtScore } from './rank';
import { fmtRunAt, historyPeriod, historyRows, isMissing, missingText, statusLabel, type HistoryRow } from './history-rows';
import type { RunListItem } from './types';

interface Props {
  runs: RunListItem[];
  /** Lượt đang xem ở vùng kết quả */
  currentId: number | null;
  /** Vai chỉ thấy điểm của mình thì không có số tóm tắt của cả đội */
  selfOnly: boolean;
  loading: boolean;
  onOpen: (run: RunListItem) => void;
}

const dash = <span className="pk-sc-dash">—</span>;

export function RunHistory({ runs, currentId, selfOnly, loading, onOpen }: Props) {
  const rows = useMemo(() => historyRows(runs), [runs]);
  const cols: ColumnsType<HistoryRow> = [
    {
      title: 'Kỳ chấm',
      render: (_, { run, latest }) => (
        <span>
          {historyPeriod(run)} {latest && <Tag color="green">mới nhất</Tag>}
        </span>
      ),
    },
    { title: 'Chạy lúc', width: 120, render: (_, { run }) => fmtRunAt(run.created_at) },
    { title: 'Người chạy', width: 150, render: (_, { run }) => run.requested_by_name ?? dash },
    { title: 'Trạng thái', width: 120, render: (_, { run }) =>
        run.status === 'failed' ? <Tag color="red">{statusLabel(run)}</Tag> : isMissing(run) ? <Tooltip title={missingText(run)}><Tag color="orange">{statusLabel(run)}</Tag></Tooltip> : statusLabel(run),
    },
    ...(selfOnly
      ? []
      : ([
          { title: 'Số người chấm', width: 110, align: 'right', render: (_, { run }) => run.staff_count ?? dash },
          { title: 'Điểm tổng TB', width: 110, align: 'right', render: (_, { run }) => (run.avg_total === null ? dash : fmtScore(run.avg_total)) },
          { title: 'Cao nhất', width: 190, render: (_, { run }) => (run.top ? `${run.top.label} · ${fmtScore(run.top.score)}` : dash) },
        ] as ColumnsType<HistoryRow>)),
    {
      title: '',
      width: 80,
      align: 'right',
      render: (_, { run }) => (
        <Button size="small" type={run.id === currentId ? 'default' : 'link'} disabled={run.id === currentId} aria-label={`Xem lượt chấm ${historyPeriod(run)}`} onClick={() => onOpen(run)}>
          {run.id === currentId ? 'Đang xem' : 'Xem'}
        </Button>
      ),
    },
  ];
  return (
    <section className="pk-sc-card pk-sc-hist">
      <div className="pk-sc-card-title">Lịch sử chấm</div>
      {rows.length === 0 && !loading ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có lượt chấm nào được lưu cho gian này. Mỗi lần bấm Chấm điểm kỳ này, kết quả được lưu 180 ngày để xem lại." />
      ) : (
        <Table
          size="small"
          rowKey={(r) => r.run.id}
          columns={cols}
          dataSource={rows}
          loading={loading}
          pagination={rows.length > 10 ? { pageSize: 10, showSizeChanger: false, hideOnSinglePage: true } : false}
          rowClassName={({ run }) => (run.id === currentId ? 'pk-sc-hist-on' : '')}
        />
      )}
      <div className="pk-sc-card-desc">Lượt chấm được lưu 180 ngày. Chấm lại cùng kỳ tạo một lượt mới, lượt cũ vẫn giữ.</div>
    </section>
  );
}
