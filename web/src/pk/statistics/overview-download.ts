// Nội dung nút Tải xuống của tab Tổng quan: số liệu theo ngày của biểu đồ hoạt động.
import type { ExportSpec } from './table-export';
import type { OverviewData } from './types';

export function buildOverviewDownload(d: OverviewData): ExportSpec {
  return {
    name: 'thong-ke-tong-quan',
    columns: [
      { key: 'key', title: 'Thời gian', kind: 'date' },
      { key: 'totalInter', title: 'Tổng tương tác', kind: 'num' },
      { key: 'messages', title: 'Tin nhắn', kind: 'num' },
      { key: 'comments', title: 'Bình luận', kind: 'num' },
      { key: 'newCust', title: 'Khách hàng mới', kind: 'num' },
      { key: 'newMsgConv', title: 'HT tin nhắn mới', kind: 'num' },
      { key: 'custMessages', title: 'Tin nhắn tới trang', kind: 'num' },
      { key: 'custComments', title: 'Bình luận tới trang', kind: 'num' },
    ],
    rows: d.keys.map((key, i) => ({
      key,
      totalInter: d.series.totalInter[i] ?? 0,
      messages: d.series.msgs[i] ?? 0,
      comments: d.series.comments[i] ?? 0,
      newCust: d.series.newCust[i] ?? 0,
      newMsgConv: d.series.newMsgConv[i] ?? 0,
      custMessages: d.series.custMessages[i] ?? 0,
      custComments: d.series.custComments[i] ?? 0,
    })),
    total: {
      key: 'Tổng',
      totalInter: d.totals.totalInter,
      messages: d.totals.messages,
      comments: d.totals.comments,
      newCust: d.totals.newCust,
      newMsgConv: d.totals.newMsgConv,
      custMessages: d.totals.custMessages,
      custComments: d.totals.custComments,
    },
  };
}
