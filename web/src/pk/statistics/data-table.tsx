// Bảng "Thống kê chi tiết": cột số canh phải, dòng Tổng ghim cuối, cuộn ngang, nút Tuỳ chỉnh cột; đăng ký nội dung cho nút Tải xuống.
import { Button, Checkbox, Popover, Table, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { Columns } from '@phosphor-icons/react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { fmtCell, type Kind } from './format';
import { useStatCtx } from './stat-context';
import type { ExportRow, ExportSpec } from './table-export';
import { UNSUPPORTED } from './types';

export interface Col {
  key: string;
  title: string;
  kind: Kind;
  width?: number;
  /** Chưa có dữ liệu trên hệ thống: hiện "—" kèm chú giải */
  unsupported?: boolean;
  /** Chú giải khi ô trống nhưng cột có hỗ trợ (vd. chưa có hội thoại để chia); false = không chú giải */
  emptyHint?: string | false;
  /** Bắt buộc hiện (cột đầu), không tắt được ở Tuỳ chỉnh cột */
  locked?: boolean;
  /** Ẩn sẵn, bật lại ở Tuỳ chỉnh cột */
  hiddenByDefault?: boolean;
  /** Canh trái cho cột chữ dài (mặc định cột đầu canh trái, các cột sau canh phải) */
  align?: 'left';
  render?: (row: ExportRow) => ReactNode;
}

const cellNode = (c: Col, row: ExportRow): ReactNode => {
  if (c.render) return c.render(row);
  const v = c.unsupported ? null : (row[c.key] ?? null);
  const text = fmtCell(c.kind, v);
  if (v === null && c.emptyHint === false) return <span className="pk-st-dash">{text}</span>;
  return v === null ? (
    <Tooltip title={c.emptyHint || UNSUPPORTED}>
      <span className="pk-st-dash">{text}</span>
    </Tooltip>
  ) : (
    text
  );
};

export interface DataTableProps {
  title: ReactNode;
  /** Dòng mô tả 12px dưới tiêu đề */
  desc?: ReactNode;
  /** Tên file khi tải xuống (không đuôi) */
  name: string;
  columns: Col[];
  rows: ExportRow[];
  total?: ExportRow;
  loading?: boolean;
  /** Nút, tab ở đầu thẻ (cạnh Tuỳ chỉnh cột) */
  controls?: ReactNode;
  /** Đăng ký làm nội dung nút Tải xuống của màn (mặc định có) */
  registerDownload?: boolean;
  emptyText?: string;
}

export function DataTable({ title, desc, name, columns, rows, total, loading, controls, registerDownload = true, emptyText = 'Không có số liệu' }: DataTableProps) {
  const { setDownload } = useStatCtx();
  // Chỉ nhớ cột người dùng đã bật/tắt; cột chưa đụng tới theo mặc định của cột (hiddenByDefault)
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isShown = (c: Col): boolean => c.locked || (toggled[c.key] ?? !c.hiddenByDefault);
  const visible = useMemo(() => columns.filter((c) => c.locked || (toggled[c.key] ?? !c.hiddenByDefault)), [columns, toggled]);
  const spec = useMemo<ExportSpec>(() => ({ name, columns: visible.map((c) => ({ key: c.key, title: c.title, kind: c.kind })), rows, total }), [name, visible, rows, total]);
  // Các tab dựng lại mảng dòng mỗi lần vẽ, nên so theo nội dung để không đặt lại nút Tải xuống vô hạn
  const sig = JSON.stringify(spec);
  useEffect(() => {
    if (!registerDownload) return;
    setDownload(JSON.parse(sig) as ExportSpec);
    return () => setDownload(null);
  }, [registerDownload, sig, setDownload]);

  const antCols: ColumnsType<ExportRow> = visible.map((c, i) => ({
    key: c.key,
    title: c.title,
    dataIndex: c.key,
    width: c.width ?? (i === 0 ? 120 : 100),
    align: i === 0 || c.align === 'left' ? 'left' : 'right',
    fixed: i === 0 ? 'left' : undefined,
    render: (_v, row) => cellNode(c, row),
  }));
  const x = visible.reduce((s, c, i) => s + (c.width ?? (i === 0 ? 120 : 100)), 0);
  const picker = (
    <div className="pk-st-colpick">
      {columns
        .filter((c) => !c.locked)
        .map((c) => (
          <Checkbox key={c.key} checked={isShown(c)} onChange={(e) => setToggled((t) => ({ ...t, [c.key]: e.target.checked }))}>
            {c.title}
          </Checkbox>
        ))}
    </div>
  );
  return (
    <div className="pk-st-card pk-st-table-card">
      <div className="pk-st-card-head">
        <div>
          <div className="pk-st-card-title">{title}</div>
          {desc && <div className="pk-st-card-desc">{desc}</div>}
        </div>
        <div className="pk-st-card-tools">
          {controls}
          <Popover content={picker} trigger="click" placement="bottomRight" title="Tuỳ chỉnh cột">
            <Button className="pk-st-tool" icon={<Columns size={20} />}>
              Tuỳ chỉnh
            </Button>
          </Popover>
        </div>
      </div>
      <Table<ExportRow>
        bordered
        rowKey="key"
        loading={loading}
        columns={antCols}
        dataSource={rows}
        pagination={false}
        scroll={{ x, y: 420 }}
        locale={{ emptyText }}
        summary={
          total
            ? () => (
                <Table.Summary fixed="bottom">
                  <Table.Summary.Row className="pk-st-total">
                    {visible.map((c, i) => (
                      <Table.Summary.Cell key={c.key} index={i} align={i === 0 || c.align === 'left' ? 'left' : 'right'}>
                        {i === 0 ? <b>Tổng</b> : <b>{cellNode(c, total)}</b>}
                      </Table.Summary.Cell>
                    ))}
                  </Table.Summary.Row>
                </Table.Summary>
              )
            : undefined
        }
      />
    </div>
  );
}
