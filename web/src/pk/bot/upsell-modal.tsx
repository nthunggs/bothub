// Hộp "Up AOV · <tên bot>" (Bot › Cài đặt bot, chỉ Quản trị): nguồn gợi ý bán thêm và CTKM riêng của bot, là một Lark Base hoặc một Google Sheets
// có hai bảng "Gợi ý bán thêm" và "CTKM". Dán link (tự nhận loại), bấm "Đồng bộ ngay", xem giờ đồng bộ, số dòng hợp lệ, phần đang áp dụng
// và dòng cần sửa kèm lý do. botHub chỉ đọc nguồn, không ghi vào nguồn.
import { Alert, Button, Input, Modal, Popconfirm, Skeleton, Table } from 'antd';
import { ArrowSquareOut, ArrowsClockwise, CheckCircle, DownloadSimple, Warning } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { fmtDateTime } from '../../lib';
import type { Bot } from '../../types';
import { useNotify } from './bot-kit';
import { buildXlsx, saveBytes, XLSX_MIME, type XlsxSheet } from './xlsx-write';
import './upsell-modal.css';

interface TableCount { rows: number; valid: number; enabled: number }
interface RowError { table: string; row: number; label: string; reasons: string[] }
interface LivePromo { name: string; date_to: string; channels: string[] }
export type SourceKind = 'lark_base' | 'google_sheets';

export interface UpsellView {
  bot_id: number;
  link: string | null;
  kind: SourceKind | null;
  lark_ready: boolean;
  every_minutes: number;
  no_permission: boolean;
  state: {
    at: string | null;
    okAt: string | null;
    ok: boolean;
    error: string | null;
    pairs: TableCount;
    promos: TableCount;
    errors: RowError[];
    errorsTruncated: boolean;
  };
  applied: { pairs_enabled: number; promos_live: LivePromo[]; promos_live_count: number; promos_upcoming: number; promos_expired: number };
  template: { file_name: string; sheets: XlsxSheet[] };
}

/** Tóm tắt Up AOV của một bot (dòng trạng thái ở danh sách bot) */
export interface UpsellBrief {
  kind: SourceKind | null;
  ok: boolean;
  error: string | null;
  synced: boolean;
  pairs_enabled: number;
  promos_enabled: number;
}

const KIND_TEXT: Record<SourceKind, string> = { lark_base: 'Lark Base', google_sheets: 'Google Sheets' };
const CHANNEL_TEXT: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', zalo: 'Zalo', shopee: 'Shopee', tiktok: 'TikTok', tiktok_shop: 'TikTok Shop' };
const num = (n: number): string => n.toLocaleString('vi-VN');
/** '2026-12-31' → '31/12/2026' */
export const dayText = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Dòng ngắn về Up AOV dưới tên bot: chưa có nguồn, số gợi ý và CTKM đang bật, hoặc lỗi đồng bộ gần nhất */
export function briefText(b: UpsellBrief | undefined): { text: string; tone: 'muted' | 'ok' | 'bad' } {
  if (!b || !b.kind) return { text: 'Up AOV: chưa có nguồn', tone: 'muted' };
  if (b.error) return { text: 'Up AOV: lỗi đồng bộ gần nhất, bấm Up AOV để xem cách sửa', tone: 'bad' };
  if (!b.synced) return { text: 'Up AOV: chưa đồng bộ lần nào', tone: 'muted' };
  return { text: `Up AOV: ${num(b.pairs_enabled)} gợi ý, ${num(b.promos_enabled)} CTKM đang bật`, tone: 'ok' };
}

/** Câu về CTKM đang bật nhưng không hiện cho nhân viên; không có thì null */
export function hiddenPromosText(upcoming: number, expired: number): string | null {
  const parts = [upcoming > 0 ? `${num(upcoming)} CTKM chưa tới ngày` : '', expired > 0 ? `${num(expired)} CTKM đã hết hạn` : ''].filter(Boolean);
  return parts.length ? `${parts.join(' và ')}: chưa dùng.` : null;
}

/** Ô số của một bảng: số dòng hợp lệ, tổng số dòng và số dòng cần sửa */
function TableTile({ name, c, synced }: { name: string; c: TableCount; synced: boolean }) {
  const bad = c.rows - c.valid;
  return (
    <div className="pk-up-tile">
      <div className="lb">Bảng {name}</div>
      {synced ? (
        <>
          <div className="val"><b>{num(c.valid)}</b> dòng hợp lệ</div>
          <div className="sub">Trên tổng {num(c.rows)} dòng{bad > 0 && <> · <span className="bad">{num(bad)} dòng cần sửa</span></>}</div>
        </>
      ) : (
        <>
          <div className="val"><b>—</b></div>
          <div className="sub">Chưa có dữ liệu</div>
        </>
      )}
    </div>
  );
}

export function UpsellModal({ bot, onClose, onChanged }: { bot: Bot; onClose: () => void; onChanged: () => void }) {
  const toast = useNotify();
  const s = useApi<UpsellView>(`/upsell-settings/bots/${bot.id}`);
  const [view, setView] = useState<UpsellView | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<'save' | 'sync' | 'remove' | null>(null);

  useEffect(() => {
    if (s.data) setView(s.data);
  }, [s.data]);
  useEffect(() => {
    if (view) setUrl(view.link ?? '');
  }, [view?.link]); // eslint-disable-line react-hooks/exhaustive-deps

  const call = async (kind: 'save' | 'sync' | 'remove', fn: () => Promise<UpsellView>, done: string): Promise<void> => {
    setBusy(kind);
    try {
      const v = await fn();
      setView(v);
      onChanged();
      if (v.state.error && kind !== 'remove') toast(v.state.error, 'error');
      else toast(done);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const base = `/upsell-settings/bots/${bot.id}`;
  const save = (): Promise<void> => call('save', () => api<UpsellView>(`${base}/link`, { method: 'PUT', body: { url } }), 'Đã lưu link và đồng bộ');
  const sync = (): Promise<void> => call('sync', () => api<UpsellView>(`${base}/sync`, { method: 'POST', body: {} }), 'Đã đồng bộ xong');
  const remove = (): Promise<void> => call('remove', () => api<UpsellView>(`${base}/link`, { method: 'PUT', body: { url: '' } }), 'Đã gỡ link');

  const body = (v: UpsellView) => {
    const st = v.state;
    const ap = v.applied;
    const synced = st.okAt !== null;
    const off = st.pairs.valid - st.pairs.enabled;
    const hidden = hiddenPromosText(ap.promos_upcoming, ap.promos_expired);
    const openText = v.kind === 'google_sheets' ? 'Mở bảng tính trên Google' : 'Mở Base trên Lark';
    const open = v.link && <a className="pk-up-ext" href={v.link} target="_blank" rel="noreferrer">{openText} <ArrowSquareOut size={14} aria-hidden /></a>;
    const downloadTemplate = (): void => saveBytes(v.template.file_name, XLSX_MIME, buildXlsx(v.template.sheets));
    return (
      <>
        {v.kind === 'lark_base' && !v.lark_ready && (
          <div className="pk-up-warn" role="alert">
            <Warning size={22} aria-hidden />
            <div><b>Chưa cấu hình ứng dụng Lark của botHub</b><p>Điền App ID và App Secret ở trang Kết nối thì botHub mới đọc được Base.</p></div>
          </div>
        )}
        {(v.kind !== 'lark_base' || v.lark_ready) && st.error && (
          <div className="pk-up-warn" role="alert">
            <Warning size={22} aria-hidden />
            <div>
              <b>{st.error}</b>
              {v.no_permission && v.kind === 'lark_base' && (
                <p>
                  Mở Base trên Lark, bấm Chia sẻ, thêm ứng dụng Lark của botHub với quyền xem. Ứng dụng đó cũng cần được cấp quyền đọc Base, việc này do người quản lý ứng dụng Lark làm.
                  Xong thì bấm Thử lại.
                </p>
              )}
              <p>{st.okAt ? `Bot vẫn dùng dữ liệu của lần đồng bộ thành công lúc ${fmtDateTime(st.okAt)}.` : 'Chưa có dữ liệu nào được đồng bộ nên bot và nhân viên chưa dùng gợi ý nào.'}</p>
            </div>
          </div>
        )}

        <label className="pk-up-label" htmlFor="pk-up-link">Link nguồn (Lark Base hoặc Google Sheets)</label>
        <div className="pk-up-link">
          <Input id="pk-up-link" value={url} maxLength={500} placeholder="https://…larksuite.com/base/… hoặc https://docs.google.com/spreadsheets/d/…" onChange={(e) => setUrl(e.target.value)} onPressEnter={() => { if (url.trim() && url.trim() !== v.link && busy === null) void save(); }} />
          <Button type="primary" loading={busy === 'save'} disabled={busy !== null || !url.trim() || url.trim() === v.link} onClick={() => void save()}>Lưu</Button>
          <Button icon={<ArrowsClockwise size={16} />} loading={busy === 'sync'} disabled={!v.link || busy !== null} onClick={() => void sync()}>{st.error ? 'Thử lại' : 'Đồng bộ ngay'}</Button>
          {v.link && (
            <Popconfirm title="Gỡ link?" description="Bot và nhân viên sẽ không còn dùng gợi ý sản phẩm và CTKM của bot này." okText="Gỡ link" cancelText="Không" onConfirm={() => void remove()}>
              <Button danger type="text" loading={busy === 'remove'} disabled={busy !== null}>Gỡ link</Button>
            </Popconfirm>
          )}
        </div>
        <div className="pk-up-hint">
          Nguồn có hai bảng: Gợi ý bán thêm và CTKM. botHub chỉ đọc, không sửa bảng của bạn. Google Sheets cần để chế độ “Bất kỳ ai có đường liên kết” (người xem).
          {open}
          <button type="button" className="pk-up-ext pk-up-btnlink" onClick={downloadTemplate}><DownloadSimple size={14} aria-hidden /> Tải file mẫu</button>
        </div>

        <div className="pk-up-sync" role="status">
          {!v.link ? <span>Chưa dán link nguồn.</span>
            : !st.at ? <span>Chưa đồng bộ lần nào.</span>
            : !synced ? <span>Chưa đồng bộ được lần nào.</span>
            : (
              <>
                {st.ok && <CheckCircle size={18} color="#0b9c69" aria-hidden />}
                <span>{st.ok ? `Đồng bộ lúc ${fmtDateTime(st.okAt!)}` : `Lần đồng bộ thành công gần nhất: ${fmtDateTime(st.okAt!)}`}</span>
                <span className="dim">· {v.kind ? `${KIND_TEXT[v.kind]}, ` : ''}tự đồng bộ {v.every_minutes} phút một lần</span>
              </>
            )}
        </div>

        <div className="pk-up-tiles">
          <TableTile name="Gợi ý bán thêm" c={st.pairs} synced={synced} />
          <TableTile name="CTKM" c={st.promos} synced={synced} />
        </div>

        <h4 className="pk-up-head">Đang áp dụng</h4>
        <div className="pk-up-big"><b>{num(ap.pairs_enabled)}</b> cặp gợi ý đang bật</div>
        <div className="pk-up-note">
          {!synced ? 'Chưa có gợi ý nào. Khung chat chưa hiện thẻ gợi ý cho tới khi botHub đọc được nguồn.'
            : st.pairs.valid === 0 ? 'Bảng chưa có dòng hợp lệ nào.'
            : ap.pairs_enabled === 0 ? `${num(st.pairs.valid)} dòng hợp lệ nhưng chưa dòng nào được bật ở nguồn, nên khung chat chưa hiện gợi ý sản phẩm.`
            : off > 0 ? `${num(st.pairs.valid)} dòng hợp lệ, trong đó ${num(off)} dòng đang tắt ở nguồn`
            : `${num(st.pairs.valid)} dòng hợp lệ, tất cả đang bật`}
        </div>
        {synced && (
          <div className="pk-up-promos">
            <h5 className="pk-up-sub">CTKM còn hạn ({num(ap.promos_live_count)})</h5>
            {ap.promos_live.length === 0 && <div className="pk-up-note">Chưa có CTKM nào đang bật và còn hạn.</div>}
            {ap.promos_live.map((p, i) => (
              <div key={`${p.name}-${i}`} className="pk-up-promo">
                <div className="nm">{p.name}</div>
                <div className="meta">Đến hết {dayText(p.date_to)} · {p.channels.length ? p.channels.map((c) => CHANNEL_TEXT[c] ?? c).join(', ') : 'Mọi gian của bot'}</div>
              </div>
            ))}
            {ap.promos_live_count > ap.promos_live.length && <div className="pk-up-note">Chỉ liệt kê {num(ap.promos_live.length)} chương trình sắp hết hạn trước.</div>}
            {hidden && <div className="pk-up-note">{hidden}</div>}
          </div>
        )}

        <h4 className="pk-up-head">Dòng cần sửa{st.errors.length > 0 && <span className="pk-up-count">{st.errorsTruncated ? `${num(st.errors.length)}+` : num(st.errors.length)}</span>}</h4>
        {st.errors.length === 0 ? (
          <div className="pk-up-empty">{synced ? 'Không có dòng nào cần sửa.' : 'Chưa có dữ liệu để kiểm. Sau khi đồng bộ được, dòng nào sai sẽ hiện ở đây.'}</div>
        ) : (
          <>
            <div className="pk-up-note" style={{ marginBottom: 8 }}>Các dòng này không được dùng. Sửa ở nguồn rồi bấm Đồng bộ ngay.</div>
            <Table<RowError & { key: string }>
              size="small" pagination={{ pageSize: 8, showSizeChanger: false, hideOnSinglePage: true }}
              dataSource={st.errors.map((e) => ({ ...e, key: `${e.table}-${e.row}` }))}
              columns={[
                { title: 'Bảng', dataIndex: 'table', width: 120 },
                { title: 'Dòng số', dataIndex: 'row', width: 76 },
                { title: 'Nội dung', dataIndex: 'label', width: 200, render: (t: string) => <span className="pk-up-cell">{t}</span> },
                { title: 'Lý do', dataIndex: 'reasons', render: (r: string[]) => <span className="pk-up-reason"><Warning size={16} aria-hidden /><span>{r.join('; ')}</span></span> },
              ]}
            />
            {st.errorsTruncated && <div className="pk-up-note" style={{ marginTop: 8 }}>Chỉ hiện {num(st.errors.length)} dòng đầu tiên. Sửa xong các dòng này rồi đồng bộ lại để thấy phần còn lại.</div>}
          </>
        )}
      </>
    );
  };

  return (
    <Modal open centered width={820} className="pk-bot-modal pk-up-modal" title={`Up AOV · ${bot.name}`} onCancel={onClose} destroyOnClose footer={<Button onClick={onClose}>Đóng</Button>}>
      {view ? body(view) : s.error ? <Alert type="error" showIcon message={s.error} action={<Button size="small" onClick={s.reload}>Thử lại</Button>} /> : <Skeleton active paragraph={{ rows: 8 }} />}
    </Modal>
  );
}
