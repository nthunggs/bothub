// Gửi tin hàng loạt trong khung nền tảng cho phép: soạn tin (chữ + một ảnh), chọn nhóm khách (gian, thẻ, khách nhắn trong N giờ/ngày),
// xem trước số khách nhận được và khách bị bỏ qua kèm lý do, xác nhận rồi gửi; danh sách đợt có nút Dừng và trạng thái từng khách.
// Chỉ Quản trị (máy chủ kiểm lại trên từng gian).
import { App as AntApp, Alert, Button, Card, Drawer, Empty, Input, InputNumber, Modal, Select, Space, Table, Tag, Tooltip } from 'antd';
import { ImageSquare, Megaphone, Trash } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, errMsg, useApi } from '../../api';
import { useSettings } from './settings-context';

interface Options {
  pages: { id: number; name: string; code: string | null; platform: string; channel_kind: string }[];
  labels: { id: number; name: string; color: string | null }[];
  max_text: number;
}

interface Preview {
  /** Dấu danh sách khách nhận được: gửi kèm khi tạo đợt, danh sách đổi thì máy chủ báo xem lại */
  set_hash: string;
  warnings: string[];
  total: number;
  eligible: number;
  skipped_count: number;
  by_reason: { reason: string; count: number }[];
  by_page: { page_id: number; page_name: string; platform: string; eligible: number; skipped: number }[];
  skipped: { conversation_id: number; customer_name: string | null; page_name: string; platform: string; reason: string }[];
}

interface BroadcastItem {
  id: number;
  text: string;
  status: 'running' | 'stopped' | 'done';
  total: number;
  eligible: number;
  has_image: boolean;
  created_by_name: string | null;
  created_at: string;
  finished_at: string | null;
  counts: Partial<Record<RecipientStatus, number>>;
}

type RecipientStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'unknown' | 'skipped' | 'cancelled';
interface Recipient {
  id: number;
  conversation_id: number;
  page_id: number;
  page_name: string;
  customer_name: string | null;
  status: RecipientStatus;
  reason: string | null;
  finished_at: string | null;
}

const BASE = '/pk/automation/broadcasts';
const R_STATUS: Record<RecipientStatus, { text: string; color: string }> = {
  queued: { text: 'Chờ gửi', color: 'blue' },
  sending: { text: 'Đang gửi', color: 'blue' },
  sent: { text: 'Đã gửi', color: 'green' },
  failed: { text: 'Lỗi', color: 'red' },
  unknown: { text: 'Không rõ', color: 'orange' },
  skipped: { text: 'Bỏ qua', color: 'default' },
  cancelled: { text: 'Đã dừng', color: 'default' },
};
const B_STATUS: Record<BroadcastItem['status'], { text: string; color: string }> = {
  running: { text: 'Đang gửi', color: 'blue' },
  stopped: { text: 'Đã dừng', color: 'orange' },
  done: { text: 'Xong', color: 'green' },
};

const fmtTime = (s: string): string => new Date(s).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

/** Khoảng "khách nhắn trong" ra số giờ gửi lên máy chủ (null = không lọc thêm). */
export function withinHours(n: number | null, unit: 'h' | 'd'): number | null {
  if (!n || n <= 0) return null;
  return unit === 'd' ? n * 24 : n;
}

async function uploadImage(file: File): Promise<{ id: string; name: string }> {
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch(`/api${BASE}/image`, { method: 'POST', headers: { 'X-Requested-With': 'fetch' }, body: form, credentials: 'same-origin' });
  const data = (await res.json().catch(() => ({}))) as { id?: string; name?: string; error?: string };
  if (!res.ok || !data.id) throw new Error(data.error ?? 'Không tải được ảnh lên');
  return { id: data.id, name: data.name ?? file.name };
}

function Composer({ options, onCreated }: { options: Options; onCreated: () => void }) {
  const { message, modal } = AntApp.useApp();
  const { pageId } = useSettings();
  const [pages, setPages] = useState<number[]>(options.pages.some((p) => p.id === pageId) ? [pageId] : []);
  const [labels, setLabels] = useState<number[]>([]);
  const [within, setWithin] = useState<number | null>(24);
  const [unit, setUnit] = useState<'h' | 'd'>('h');
  const [text, setText] = useState('');
  const [image, setImage] = useState<{ id: string; name: string; url: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // Gửi kèm nội dung để máy chủ kiểm giới hạn ký tự từng nền tảng (Instagram 1000, kể cả chữ ký của gian)
  const segment = { page_ids: pages, label_ids: labels, within_hours: withinHours(within, unit), image_id: image?.id ?? null, text: text.trim() || undefined };
  const segKey = JSON.stringify(segment);
  // Đổi nhóm khách, ảnh hay nội dung thì danh sách đã xem không còn đúng: xem lại trước khi gửi
  useEffect(() => setPreview(null), [segKey]);
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);

  const pick = async (f: File | undefined): Promise<void> => {
    if (!f) return;
    setUploading(true);
    try {
      const up = await uploadImage(f);
      setImage({ ...up, url: URL.createObjectURL(f) });
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const runPreview = async (): Promise<Preview | null> => {
    setBusy(true);
    try {
      const p = await api<Preview>(`${BASE}/preview`, { method: 'POST', body: segment });
      setPreview(p);
      return p;
    } catch (e) {
      message.error(errMsg(e));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const send = async (p: Preview): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<{ id: number; eligible: number }>(BASE, { method: 'POST', body: { ...segment, text, confirm_eligible: p.eligible, confirm_hash: p.set_hash } });
      message.success(`Đã bắt đầu gửi cho ${r.eligible} khách`);
      setText('');
      setImage(null);
      setPreview(null);
      onCreated();
    } catch (e) {
      if (e instanceof ApiError && e.extra.code === 'count_changed') {
        message.warning(e.message);
        await runPreview();
      } else message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = (p: Preview): void => {
    modal.confirm({
      title: `Gửi tin cho ${p.eligible} khách?`,
      content: (
        <div>
          <p>Tin gửi lần lượt, mỗi gian cách nhau 2 giây, hiện trong từng hội thoại. {p.skipped_count ? `${p.skipped_count} khách ngoài khung cho phép sẽ được bỏ qua.` : ''}</p>
          <p>Đang gửi vẫn bấm Dừng được; tin đã gửi thì không thu hồi được.</p>
        </div>
      ),
      okText: `Gửi cho ${p.eligible} khách`,
      cancelText: 'Chưa gửi',
      onOk: () => send(p),
    });
  };
  const canSend = pages.length > 0 && text.trim().length > 0 && !uploading;
  return (
    <Card className="pk-set-card" variant="borderless" title={<><Megaphone size={20} style={{ verticalAlign: -4, marginRight: 8 }} /><span>Soạn tin gửi hàng loạt</span><div className="pk-set-card-sub">Chỉ gửi cho khách còn trong khung nền tảng cho phép: Messenger, Instagram, WhatsApp, Shopee, TikTok Seller 24 giờ; Zalo OA 48 giờ từ tin cuối của khách. Không gửi Zalo cá nhân.</div></>}>
      <label className="pk-set-field-label">Gian</label>
      <Select mode="multiple" className="pk-set-field" style={{ width: '100%' }} value={pages} onChange={setPages} placeholder="Chọn gian" optionFilterProp="label"
        options={options.pages.map((p) => ({ value: p.id, label: `${p.code ? `${p.code} · ` : ''}${p.name}` }))} />
      <label className="pk-set-field-label">Thẻ hội thoại (bỏ trống = mọi khách)</label>
      <Select mode="multiple" className="pk-set-field" style={{ width: '100%' }} value={labels} onChange={setLabels} placeholder="Khách có ít nhất một thẻ đã chọn" optionFilterProp="label"
        options={options.labels.map((l) => ({ value: l.id, label: l.name }))} />
      <label className="pk-set-field-label">Khách nhắn trong (bỏ trống = theo khung của nền tảng)</label>
      <Space.Compact className="pk-set-field">
        <InputNumber min={1} max={unit === 'd' ? 30 : 720} value={within} onChange={(v) => setWithin(v === null ? null : Number(v))} placeholder="Số" />
        <Select value={unit} onChange={setUnit} style={{ width: 90 }} options={[{ value: 'h', label: 'giờ' }, { value: 'd', label: 'ngày' }]} />
      </Space.Compact>
      <label className="pk-set-field-label" htmlFor="pk-bc-text">Nội dung</label>
      <Input.TextArea id="pk-bc-text" className="pk-set-field" rows={5} maxLength={options.max_text} showCount value={text} onChange={(e) => setText(e.target.value)} placeholder="Chữ ký của từng gian (Cài đặt › Công cụ) được thêm khi gửi" />
      <div className="pk-bc-image">
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden onChange={(e) => void pick(e.target.files?.[0])} />
        {image ? (
          <>
            <img src={image.url} alt={image.name} />
            <span className="pk-cr-hint">{image.name}</span>
            <Button size="small" type="text" danger icon={<Trash size={16} />} onClick={() => setImage(null)}>Bỏ ảnh</Button>
          </>
        ) : (
          <Button icon={<ImageSquare size={18} />} loading={uploading} onClick={() => fileRef.current?.click()}>Thêm một ảnh</Button>
        )}
        <span className="pk-cr-hint">Instagram và kênh sàn chưa nhận ảnh thì khách của kênh đó được bỏ qua.</span>
      </div>
      <div className="pk-set-toolbar" style={{ marginTop: 16, marginBottom: 0 }}>
        <Button disabled={!pages.length || uploading} loading={busy && !preview} onClick={() => void runPreview()}>Xem số khách nhận được</Button>
        <span className="sp" />
        <Button type="primary" disabled={!canSend || !preview || preview.eligible === 0} loading={busy && !!preview} onClick={() => preview && confirm(preview)}>
          {preview ? `Gửi cho ${preview.eligible} khách` : 'Gửi'}
        </Button>
      </div>
      {preview && (
        <div className="pk-bc-preview">
          {preview.warnings.map((w) => <Alert key={w} type="warning" showIcon message={w} />)}
          <Alert type={preview.eligible ? 'success' : 'warning'} showIcon
            message={`${preview.eligible} khách nhận được · ${preview.skipped_count} khách bỏ qua (tổng ${preview.total})`}
            description={preview.by_page.map((p) => `${p.page_name}: ${p.eligible} nhận, ${p.skipped} bỏ qua`).join(' · ')} />
          {preview.skipped_count > 0 && (
            <>
              <div className="pk-bc-reasons">{preview.by_reason.map((r) => <Tag key={r.reason}>{r.reason}: {r.count}</Tag>)}</div>
              <Table size="small" rowKey="conversation_id" pagination={{ pageSize: 10, hideOnSinglePage: true }} dataSource={preview.skipped}
                columns={[
                  { title: 'Khách', render: (_: unknown, s: Preview['skipped'][number]) => s.customer_name ?? 'Khách chưa có tên' },
                  { title: 'Gian', dataIndex: 'page_name' },
                  { title: 'Lý do bỏ qua', dataIndex: 'reason' },
                ]} />
              {preview.skipped_count > preview.skipped.length && <div className="pk-cr-hint">Hiện {preview.skipped.length} trên {preview.skipped_count} khách bỏ qua.</div>}
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const res = useApi<{ broadcast: BroadcastItem; recipients: Recipient[] }>(`${BASE}/${id}`);
  const running = res.data?.broadcast.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(res.reload, 5000);
    return () => clearInterval(t);
  }, [running, res.reload]);
  return (
    <Drawer open width={720} title={`Đợt gửi #${id}`} onClose={onClose} destroyOnClose>
      {res.data && <p className="pk-bc-text">{res.data.broadcast.text}</p>}
      <Table<Recipient> size="small" rowKey="id" loading={res.loading && !res.data} dataSource={res.data?.recipients ?? []} pagination={{ pageSize: 50, hideOnSinglePage: true }}
        columns={[
          { title: 'Khách', render: (_: unknown, r) => <a href={`/admin/p/${r.page_id}?c=${r.conversation_id}`} target="_blank" rel="noreferrer">{r.customer_name ?? 'Khách chưa có tên'}</a> },
          { title: 'Gian', dataIndex: 'page_name' },
          { title: 'Trạng thái', width: 110, render: (_: unknown, r) => <Tag color={R_STATUS[r.status].color}>{R_STATUS[r.status].text}</Tag> },
          { title: 'Lý do', render: (_: unknown, r) => <span className="pk-cr-hint">{r.reason ?? ''}</span> },
        ]} />
    </Drawer>
  );
}

function History({ tick }: { tick: number }) {
  const { message } = AntApp.useApp();
  const res = useApi<{ broadcasts: BroadcastItem[] }>(`${BASE}?limit=30&t=${tick}`);
  const [open, setOpen] = useState<number | null>(null);
  const list = res.data?.broadcasts ?? [];
  const anyRunning = list.some((b) => b.status === 'running');
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(res.reload, 5000);
    return () => clearInterval(t);
  }, [anyRunning, res.reload]);
  const stop = async (b: BroadcastItem): Promise<void> => {
    try {
      const r = await api<{ cancelled: number }>(`${BASE}/${b.id}/stop`, { method: 'POST' });
      message.success(`Đã dừng, ${r.cancelled} khách chưa gửi`);
    } catch (e) {
      message.error(errMsg(e));
    }
    res.reload();
  };
  return (
    <Card className="pk-set-card" variant="borderless" title={<><span>Các đợt đã gửi</span><div className="pk-set-card-sub">Tự làm mới mỗi 5 giây khi có đợt đang gửi</div></>}>
      <Table<BroadcastItem> rowKey="id" loading={res.loading && !res.data} dataSource={list} pagination={false} locale={{ emptyText: 'Chưa có đợt gửi nào' }}
        columns={[
          { title: 'Lúc', width: 110, render: (_: unknown, b) => fmtTime(b.created_at) },
          { title: 'Nội dung', render: (_: unknown, b) => <Tooltip title={b.text}><span className="pk-bc-clip">{b.has_image ? '[Ảnh] ' : ''}{b.text}</span></Tooltip> },
          { title: 'Người gửi', width: 130, render: (_: unknown, b) => b.created_by_name ?? '—' },
          {
            title: 'Tiến độ', width: 220, render: (_: unknown, b) => (
              <div className="pk-cr-stats">
                <span className="ok">{b.counts.sent ?? 0}/{b.eligible} đã gửi</span>
                <span className={(b.counts.failed ?? 0) + (b.counts.unknown ?? 0) ? 'bad' : ''}>{(b.counts.failed ?? 0) + (b.counts.unknown ?? 0)} lỗi · {b.counts.skipped ?? 0} bỏ qua</span>
                {(b.counts.cancelled ?? 0) > 0 && <span>{b.counts.cancelled} đã dừng</span>}
              </div>
            ),
          },
          { title: 'Trạng thái', width: 100, render: (_: unknown, b) => <Tag color={B_STATUS[b.status].color}>{B_STATUS[b.status].text}</Tag> },
          {
            title: '', width: 130, align: 'right', render: (_: unknown, b) => (
              <span style={{ whiteSpace: 'nowrap' }}>
                <Button size="small" type="link" onClick={() => setOpen(b.id)}>Xem</Button>
                {b.status === 'running' && (
                  <Button size="small" type="link" danger onClick={() => Modal.confirm({ title: 'Dừng đợt gửi này?', content: 'Khách chưa gửi sẽ không nhận tin. Tin đã gửi không thu hồi được.', okText: 'Dừng', okButtonProps: { danger: true }, cancelText: 'Không', onOk: () => stop(b) })}>
                    Dừng
                  </Button>
                )}
              </span>
            ),
          },
        ]} />
      {open !== null && <Detail id={open} onClose={() => { setOpen(null); res.reload(); }} />}
    </Card>
  );
}

export function BroadcastSection() {
  const opts = useApi<Options>(`${BASE}/options`);
  const [tick, setTick] = useState(0);
  const head = <div className="pk-set-head"><h2 className="pk-set-title">Gửi tin hàng loạt</h2></div>;
  if (opts.error) {
    return <>{head}<Alert type={opts.error.includes('quyền') || opts.error.includes('Quản') ? 'info' : 'error'} showIcon message={opts.error} /></>;
  }
  if (!opts.data) return <>{head}<Card loading className="pk-set-card" variant="borderless" /></>;
  if (!opts.data.pages.length) return <>{head}<Card className="pk-set-card" variant="borderless"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Bạn chưa là Quản trị của gian nào" /></Card></>;
  return (
    <>
      {head}
      <Composer options={opts.data} onCreated={() => setTick((t) => t + 1)} />
      <History tick={tick} />
    </>
  );
}
