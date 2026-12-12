// Lịch sử: 5 tab, đọc từ nhật ký thao tác; mỗi dòng có người, giờ, nội dung trước → sau. Dòng đổi giá trị tuỳ chọn có nút khôi phục về giá trị trước.
import { App as AntApp, Avatar, Button, Card, Collapse, Empty, Spin, Tabs, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { api, errMsg } from '../../api';
import { pageApi, useSettings } from './settings-context';
import type { HistoryChange, HistoryEntry, HistoryTab, RestoreResult } from './types';

const TABS: { key: HistoryTab; label: string }[] = [
  { key: 'general', label: 'Cài đặt chung' },
  { key: 'tag', label: 'Thẻ hội thoại' },
  { key: 'reply', label: 'Hỗ trợ trả lời' },
  { key: 'rotation', label: 'Chế độ xoay vòng' },
  { key: 'tools', label: 'Công cụ' },
];

function Pill({ v }: { v: string | null }) {
  if (v === null) return null;
  if (v === 'Bật') return <Tag color="green" bordered={false}>Bật</Tag>;
  if (v === 'Tắt') return <Tag color="red" bordered={false}>Tắt</Tag>;
  return <Tag bordered={false} style={{ maxWidth: 260, whiteSpace: 'normal', wordBreak: 'break-all' }}>{v}</Tag>;
}

function Change({ c, verb }: { c: HistoryChange; verb: string }) {
  return (
    <div className="pk-set-hist-line">
      <span>{verb} <b>{c.label}</b></span>
      {c.before !== null && <><Pill v={c.before} /> <span>→</span></>}
      <Pill v={c.after} />
    </div>
  );
}

function Entry({ e, onRestored }: { e: HistoryEntry; onRestored: () => void }) {
  const { modal, message } = AntApp.useApp();
  const { pageId, bundle, reload } = useSettings();
  const [busy, setBusy] = useState(false);
  const first = e.changes[0];
  const verb = e.restored_from !== null ? 'Đã khôi phục' : 'Đã cập nhật';

  const restore = async (): Promise<void> => {
    setBusy(true);
    try {
      const url = pageApi(pageId, `/history/${e.id}/restore`);
      const preview = await api<RestoreResult>(url, { method: 'POST', body: { dry_run: true } });
      if (preview.nothing_to_restore) {
        message.info('Không có gì để khôi phục: các tuỳ chọn đã đúng giá trị cũ');
        return;
      }
      modal.confirm({
        title: 'Khôi phục giá trị trước?',
        okText: 'Khôi phục',
        cancelText: 'Huỷ',
        content: (
          <div>
            {preview.plan.map((p) => (
              <div key={p.key} className="pk-set-hist-line">
                <b>{p.label}</b> <Pill v={p.current} /> <span>→</span> <Pill v={p.restore} />
              </div>
            ))}
            {preview.skipped.length > 0 && <div className="pk-set-row-desc">Bỏ qua (không còn dùng được): {preview.skipped.join(', ')}</div>}
          </div>
        ),
        onOk: async () => {
          try {
            const r = await api<RestoreResult>(url, { method: 'POST', body: {} });
            message.success(r.nothing_to_restore ? 'Không có gì để khôi phục' : 'Đã khôi phục');
            reload();
            onRestored();
          } catch (err) {
            message.error(errMsg(err));
          }
        },
      });
    } catch (err) {
      message.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pk-set-hist-item">
      <div className="pk-set-hist-top">
        <Avatar size={24}>{(e.user_name ?? '?').trim().charAt(0).toUpperCase()}</Avatar>
        <b>{e.user_name ?? 'Hệ thống'}</b>
        <span className="pk-set-row-desc">{new Date(e.at).toLocaleString('vi-VN')}</span>
        <span className="pk-set-hist-code">{e.code}</span>
        {e.restorable && bundle.can_edit && <Button size="small" loading={busy} onClick={() => void restore()}>Khôi phục giá trị trước</Button>}
      </div>
      {first && <Change c={first} verb={verb} />}
      {e.changes.length > 1 && (
        <Collapse ghost size="small" items={[{ key: 'more', label: `Xem thêm ${e.changes.length - 1} thay đổi`, children: e.changes.slice(1).map((c, i) => <Change key={i} c={c} verb={verb} />) }]} />
      )}
    </div>
  );
}

function Feed({ tab }: { tab: HistoryTab }) {
  const { pageId } = useSettings();
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = async (before: number | null, reset: boolean): Promise<void> => {
    setLoading(true);
    try {
      const r = await api<{ entries: HistoryEntry[]; next_before: number | null }>(pageApi(pageId, `/history?tab=${tab}&limit=30${before ? `&before=${before}` : ''}`));
      setItems((cur) => (reset ? r.entries : [...cur, ...r.entries]));
      setNext(r.next_before);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, pageId]);
  if (error) return <Empty description={error} />;
  return (
    <div>
      {items.map((e) => <Entry key={e.id} e={e} onRestored={() => void load(null, true)} />)}
      {!loading && items.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có thay đổi nào" />}
      {loading && <div style={{ textAlign: 'center', padding: 16 }}><Spin /></div>}
      {next && !loading && <div style={{ textAlign: 'center', padding: 8 }}><Button size="small" onClick={() => void load(next, false)}>Xem thêm</Button></div>}
    </div>
  );
}

export function HistorySection() {
  const [tab, setTab] = useState<HistoryTab>('general');
  return (
    <>
      <Tabs className="pk-set-tabs-big pk-set-tabs-page" activeKey={tab} onChange={(k) => setTab(k as HistoryTab)} items={TABS.map((t) => ({ key: t.key, label: t.label }))} />
      <div className="pk-set-hist">
        <Card className="pk-set-card pk-set-hist-list" variant="borderless">
          <Feed tab={tab} />
        </Card>
        <Card className="pk-set-card pk-set-hist-note" title="Lưu ý" variant="borderless">
          <ul className="pk-set-hist-tips">
            <li>Mỗi dòng ghi người đổi, thời gian và giá trị trước → sau.</li>
            <li>Bấm "Xem thêm" để mở các thay đổi còn lại của cùng một lần lưu.</li>
            <li>"Khôi phục giá trị trước" đưa các tuỳ chọn của đúng lần đổi đó về giá trị cũ, và ghi thêm một dòng mới. Chỉ có ở dòng đổi giá trị tuỳ chọn; thêm, sửa, xoá thẻ, mẫu trả lời nhanh hay danh sách xoay vòng chưa khôi phục được.</li>
          </ul>
        </Card>
      </div>
    </>
  );
}
