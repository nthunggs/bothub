// Gian WhatsApp quét mã (chỉ Quản trị): danh sách người được đồng bộ và ô "Kéo tin cũ của một số".
// Danh sách trống = đồng bộ mọi người. Có số = chỉ tin 1-1 của những số đó vào botHub (lọc ngay tại cầu nối).
import { Button, Checkbox, Input, Modal, Select } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { useNotify } from './bot-kit';

interface Entry { phone: string; note: string }
interface SyncView { entries: Entry[]; count: number; mode: 'all' | 'list'; dropped: number | null; bridge_ok: boolean }
interface PullView { state: string; text: string; count?: number; conversation_id: number | null }

const toLines = (entries: Entry[]): string => entries.map((e) => (e.note ? `+${e.phone} | ${e.note}` : `+${e.phone}`)).join('\n');
const parseLines = (text: string): Entry[] =>
  text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const [phone = '', ...note] = l.split('|');
    return { phone: phone.trim(), note: note.join('|').trim() };
  });

export function WhatsappQrSync({ pageId }: { pageId: number }) {
  const toast = useNotify();
  const sync = useApi<SyncView>(`/channels/whatsapp-qr/pages/${pageId}/sync`);
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [phone, setPhone] = useState('');
  const [days, setDays] = useState(3);
  const [addToList, setAddToList] = useState<boolean | null>(null);
  const [pull, setPull] = useState<PullView | null>(null);
  const [pulling, setPulling] = useState(false);
  const timer = useRef<number | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  const data = sync.data;
  const hasList = (data?.count ?? 0) > 0;
  const tick = addToList ?? hasList;

  const save = (): void => {
    setSaving(true);
    api(`/channels/whatsapp-qr/pages/${pageId}/sync`, { method: 'PUT', body: { entries: parseLines(text) } })
      .then(() => { toast('Đã lưu danh sách đồng bộ'); setEdit(false); sync.reload(); })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setSaving(false));
  };

  const poll = useCallback((): void => {
    api<PullView>(`/channels/whatsapp-qr/pages/${pageId}/pull`)
      .then((v) => {
        if (!alive.current) return;
        setPull(v);
        if (v.state === 'running' || v.state === 'idle') {
          timer.current = window.setTimeout(poll, 2000);
          return;
        }
        setPulling(false);
        sync.reload();
      })
      .catch((e: unknown) => { setPulling(false); toast(errMsg(e), 'error'); });
  }, [pageId, sync, toast]);

  const start = (): void => {
    setPulling(true);
    setPull(null);
    api(`/channels/whatsapp-qr/pages/${pageId}/pull`, { method: 'POST', body: { phone, days, add_to_list: tick } })
      .then(() => { setPull({ state: 'running', text: 'Đang hỏi điện thoại…', conversation_id: null }); timer.current = window.setTimeout(poll, 2000); })
      .catch((e: unknown) => { setPulling(false); toast(errMsg(e), 'error'); });
  };

  return (
    <div className="pk-waqr-sync">
      <div className="pk-waqr-sync-line">
        <span>{data ? (data.mode === 'all' ? 'Đang đồng bộ: mọi người' : `Đang đồng bộ: ${data.count} người trong danh sách`) : 'Đang đọc danh sách đồng bộ…'}</span>
        {data?.dropped ? <span className="pk-bot-muted"> · đã bỏ {data.dropped} tin của người ngoài danh sách từ lần khởi động dịch vụ gần nhất</span> : null}
        <Button size="small" type="link" onClick={() => { setText(toLines(data?.entries ?? [])); setEdit(true); }}>Sửa danh sách</Button>
      </div>
      <div className="pk-waqr-sync-pull">
        <span>Kéo tin cũ của một số</span>
        <Input size="small" style={{ width: 180 }} placeholder="+84901234567" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <Select size="small" style={{ width: 110 }} value={days} onChange={setDays} options={[3, 7, 30].map((d) => ({ value: d, label: `${d} ngày gần nhất` }))} />
        <Checkbox checked={tick} onChange={(e) => setAddToList(e.target.checked)}>Thêm số này vào danh sách đồng bộ</Checkbox>
        <Button size="small" type="primary" loading={pulling} disabled={!phone.trim()} onClick={start}>Kéo tin</Button>
      </div>
      {tick && !hasList && <div className="pk-bot-muted">Danh sách đang trống: thêm số này thì từ giờ chỉ đồng bộ số này, tin của người khác sẽ bị bỏ.</div>}
      {pull && <div className="pk-bot-muted">{pull.text}</div>}
      <Modal open={edit} centered title="Danh sách người được đồng bộ" okText="Lưu" cancelText="Đóng" confirmLoading={saving} onOk={save} onCancel={() => setEdit(false)} destroyOnClose>
        <div className="pk-wa-help">Mỗi dòng một số quốc tế, có thể thêm ghi chú tên sau dấu |. Ví dụ: +84901234567 | Chị Lan. Để trống = đồng bộ mọi người. Hội thoại đã có của người ngoài danh sách vẫn giữ nguyên, chỉ không nhận tin mới.</div>
        <Input.TextArea rows={10} value={text} onChange={(e) => setText(e.target.value)} />
      </Modal>
    </div>
  );
}
