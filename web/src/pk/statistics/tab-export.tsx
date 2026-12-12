// Tab Sao lưu: tạo yêu cầu xuất tin nhắn từ hội thoại ra CSV (hoặc danh sách số điện thoại không trùng) và xem Lịch sử. Chỉ Quản trị.
import { Alert, Button, Checkbox, Radio, Select, Table, Tag, message } from 'antd';
import { DownloadSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { atLeast, useUser } from '../../auth';
import { fmtBucket } from './format';
import { useStatCtx } from './stat-context';
import type { ExportItem } from './types';
import { UNSUPPORTED } from './types';
import { Card } from './ui';

type Kind = 'comment' | 'inbox' | 'page_messages' | 'has_phone';
const KIND_OPTIONS: { label: string; value: Kind }[] = [
  { label: 'Bình luận', value: 'comment' },
  { label: 'Hộp thư', value: 'inbox' },
  { label: 'Tin nhắn gửi bởi trang', value: 'page_messages' },
  { label: 'Có số điện thoại', value: 'has_phone' },
];
const SOURCES = [
  { value: 'messages', label: 'Tin nhắn từ hội thoại' },
  { value: 'ads', label: `Hội thoại từ quảng cáo — ${UNSUPPORTED}`, disabled: true },
  { value: 'calls', label: `Cuộc gọi và ghi âm — ${UNSUPPORTED}`, disabled: true },
  { value: 'customers', label: `Thông tin khách hàng — ${UNSUPPORTED}`, disabled: true },
];

const fmtTime = (iso: string): string => {
  const d = new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString();
  return `${fmtBucket(d.slice(0, 10))} ${d.slice(11, 16)}`;
};

export function ExportTab() {
  const user = useUser();
  const { params } = useStatCtx();
  const isAdmin = atLeast(user, 'admin');
  const [kinds, setKinds] = useState<Kind[]>(['comment', 'inbox']);
  const [labels, setLabels] = useState<number[]>([]);
  const [format, setFormat] = useState<'csv' | 'phones_txt'>('csv');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const ids = params.pageIds.join(',');
  const labelList = useApi<{ labels: { id: number; name: string }[] }>(isAdmin ? '/inbox/labels' : null);
  const history = useApi<{ exports: ExportItem[] }>(isAdmin && ids ? `/pk/statistics/export?page_ids=${ids}&_=${tick}` : null);

  if (!isAdmin) {
    return <Alert type="info" showIcon message="Chỉ Quản trị tạo được yêu cầu sao lưu và xem lịch sử sao lưu." />;
  }

  const create = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<{ id: number; row_count: number }>('/pk/statistics/export', {
        method: 'POST',
        body: { page_ids: params.pageIds, from: params.from, to: params.to, kinds, label_ids: labels, format },
      });
      void message.success(`Đã tạo yêu cầu: ${r.row_count} dòng`);
      setTick((t) => t + 1);
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pk-st-grid">
      <Card title="Sao lưu">
        <div className="pk-st-form">
          <div className="pk-st-form-row">
            <label>Nguồn</label>
            <Select value="messages" options={SOURCES} style={{ width: 320 }} />
          </div>
          <div className="pk-st-form-row">
            <label>Lọc</label>
            <Checkbox.Group options={KIND_OPTIONS} value={kinds} onChange={(v) => setKinds(v as Kind[])} />
            <Checkbox disabled>Đánh giá</Checkbox>
          </div>
          <div className="pk-st-form-row">
            <label>Thẻ hội thoại</label>
            <Select
              mode="multiple"
              allowClear
              placeholder="Tất cả thẻ"
              style={{ width: 320 }}
              value={labels}
              onChange={setLabels}
              options={(labelList.data?.labels ?? []).map((l) => ({ value: l.id, label: l.name }))}
            />
          </div>
          <div className="pk-st-form-row">
            <label>Tuỳ chọn xuất file</label>
            <Radio.Group value={format} onChange={(e) => setFormat(e.target.value as 'csv' | 'phones_txt')}>
              <Radio value="csv">Excel (CSV)</Radio>
              <Radio value="phones_txt">Danh sách số điện thoại không trùng (txt)</Radio>
            </Radio.Group>
          </div>
          <div className="pk-st-form-row">
            <label />
            <span className="pk-st-note">Khoảng thời gian lấy theo ô ngày giờ ở góc phải. Tối đa 100.000 dòng mỗi yêu cầu; không chọn "Tin nhắn gửi bởi trang" thì chỉ xuất tin của khách.</span>
          </div>
          <div className="pk-st-form-row">
            <label />
            <Button type="primary" loading={busy} onClick={() => void create()} disabled={!params.pageIds.length}>
              Tạo yêu cầu
            </Button>
          </div>
        </div>
      </Card>
      <Card title="Lịch sử">
        <Table<ExportItem>
          size="small"
          rowKey="id"
          loading={history.loading}
          dataSource={history.data?.exports ?? []}
          pagination={false}
          locale={{ emptyText: 'Chưa có yêu cầu sao lưu nào' }}
          columns={[
            { title: 'Thời gian tạo', dataIndex: 'created_at', width: 150, render: fmtTime },
            { title: 'Người tạo', dataIndex: 'requested_by', width: 140, render: (v: string | null) => v ?? '—' },
            { title: 'Khoảng thời gian', key: 'range', render: (_v, r) => `${fmtTime(r.from_at)} → ${fmtTime(r.to_at)}` },
            { title: 'Nội dung', key: 'what', render: (_v, r) => (r.filters.format === 'phones_txt' ? 'Số điện thoại (txt)' : 'Tin nhắn (CSV)') },
            { title: 'Số dòng', dataIndex: 'row_count', align: 'right', width: 90 },
            { title: 'Trạng thái', dataIndex: 'status', width: 110, render: (s: string) => (s === 'done' ? <Tag color="green">Hoàn tất</Tag> : <Tag color="red">Lỗi</Tag>) },
            {
              title: 'Tải xuống',
              key: 'dl',
              width: 110,
              render: (_v, r) =>
                r.status === 'done' ? (
                  <a href={`/api/pk/statistics/export/${r.id}/file`} download>
                    <DownloadSimple size={15} /> {r.file_name ?? 'Tải'}
                  </a>
                ) : (
                  '—'
                ),
            },
          ]}
        />
        <div className="pk-st-note">File giữ 30 ngày rồi tự xoá.</div>
      </Card>
    </div>
  );
}
