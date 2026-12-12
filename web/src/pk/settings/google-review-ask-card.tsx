// Connect › Google Business › tab "Cấu hình Feedback" (Quản trị; trước 09/12/2026 nằm ở Cài đặt › Nhân viên), gồm 3 thẻ: lời xin đánh giá, cửa hàng (nối kho, link, hành động), trang khách thấy khi bấm link.
// Cơ sở của nhân viên chính là Kho chính của họ ở Cài đặt › Nhân viên; ở đây chỉ nối mỗi kho với một cửa hàng một lần.
import { App as AntApp, Alert, Button, Card, Input, Popover, Select, Skeleton, Switch, Table, Tag, Tooltip } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { Question } from '@phosphor-icons/react';
import type { ColumnsType } from 'antd/es/table';
import { useEffect, useRef, useState } from 'react';
import { api, errMsg, useApi } from '../../api';

interface StoreCfg {
  id: number;
  name: string;
  link: string | null;
  source: 'override' | 'google' | null;
  override: string | null;
  bridge_url: string | null;
  share_url: string | null;
}
interface Cfg {
  bridge_enabled: boolean;
  /** Gốc của link trang trung gian đang dùng (tên miền riêng nếu đã đặt, không thì địa chỉ botHub) */
  bridge_origin: string;
  brand: { name: string; accent: string; logo_url: string | null; share_url: string | null };
  template: string;
  default_template: string;
  template_max: number;
  stores: StoreCfg[];
  locations: Record<string, number>;
}

function LinkRow({ s, onSaved }: { s: StoreCfg; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const [v, setV] = useState(s.override ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(s.override ?? ''), [s.override]);
  const save = async (url: string | null): Promise<void> => {
    setBusy(true);
    try {
      await api(`/pk/google-review/config/stores/${s.id}/link`, { method: 'PUT', body: { url } });
      message.success(url ? 'Đã lưu link đánh giá' : 'Đã bỏ link nhập tay');
      onSaved();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pk-rv-linkrow">
      <Input value={v} onChange={(e) => setV(e.target.value)} placeholder="Dán link viết đánh giá (https://...)" maxLength={500} />
      <Button loading={busy} disabled={v.trim() === (s.override ?? '')} onClick={() => void save(v.trim() || null)}>Lưu</Button>
      {s.override && <Button danger type="link" disabled={busy} onClick={() => void save(null)}>Bỏ link tay</Button>}
    </div>
  );
}


function Hint({ title }: { title: string }) {
  return <Tooltip title={title}><span className="pk-rv-hint" tabIndex={0} aria-label="Giải thích"><Question size={15} /></span></Tooltip>;
}

function CardHead({ title, desc, hint }: { title: string; desc: string; hint?: string }) {
  return (
    <div className="pk-rv-head">
      <div className="pk-rv-title"><h3 className="pk-set-subhead pk-rv-h">{title}</h3>{hint && <Hint title={hint} />}</div>
      <div className="pk-set-row-desc">{desc}</div>
    </div>
  );
}

/** Ảnh hiện trong khung xem trước khi link của cửa hàng này được gửi qua tin nhắn; chưa có ảnh riêng thì dùng ảnh chung. */
function StoreShareImage({ s, onSaved }: { s: StoreCfg; onSaved: () => void }) {
  const { message } = AntApp.useApp();
  const input = useRef<HTMLInputElement>(null);
  const upload = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const res = await fetch(`/api/pk/google-review/config/stores/${s.id}/share-image`, { method: 'PUT', headers: { 'X-Requested-With': 'fetch', 'Content-Type': file.type || 'image/jpeg' }, body: file, credentials: 'same-origin' });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Không tải được ảnh');
      message.success('Đã đổi ảnh của cửa hàng');
      onSaved();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      if (input.current) input.current.value = '';
    }
  };
  const remove = async (): Promise<void> => {
    try {
      await api(`/pk/google-review/config/stores/${s.id}/share-image`, { method: 'DELETE' });
      message.success('Đã gỡ ảnh riêng, cửa hàng dùng ảnh chung');
      onSaved();
    } catch (e) {
      message.error(errMsg(e));
    }
  };
  return (
    <div className="pk-rv-inline">
      {s.share_url ? <img className="pk-rv-share" src={s.share_url} alt="Ảnh gửi link" /> : <span className="pk-set-row-desc">Dùng ảnh chung</span>}
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void upload(e.target.files?.[0])} />
      <Button size="small" type="link" onClick={() => input.current?.click()}>{s.share_url ? 'Đổi' : 'Tải ảnh riêng'}</Button>
      {s.share_url && <Button size="small" type="link" danger onClick={() => void remove()}>Gỡ</Button>}
    </div>
  );
}

export function GoogleReviewAskCard({ sapoLocations, sapoError }: { sapoLocations: { id: string; name: string }[] | null; sapoError: string | null }) {
  const { message } = AntApp.useApp();
  const cfg = useApi<Cfg>('/pk/google-review/config');
  const [tpl, setTpl] = useState<string | null>(null);
  // Ô tên miền của link gửi khách: null = chưa sửa, hiện giá trị đang lưu
  const [originDraft, setOriginDraft] = useState<string | null>(null);
  // Tên và màu trên trang khách thấy khi bấm link: null = chưa sửa
  const [brandDraft, setBrandDraft] = useState<{ name?: string; accent?: string } | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const shareInput = useRef<HTMLInputElement>(null);
  const tplRef = useRef<TextAreaRef>(null);
  const [openLink, setOpenLink] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const data = cfg.data;
  useEffect(() => {
    if (data) setTpl(data.template);
  }, [data]);
  if (cfg.error) return <Alert type="error" showIcon message={cfg.error} action={<Button size="small" onClick={cfg.reload}>Thử lại</Button>} />;
  if (!data || tpl === null) return <Skeleton active paragraph={{ rows: 4 }} />;

  const saveTemplate = async (next: string | null): Promise<void> => {
    setBusy(true);
    try {
      const r = await api<{ template: string }>('/pk/google-review/config/template', { method: 'PUT', body: { template: next } });
      setTpl(r.template);
      message.success('Đã lưu mẫu lời xin đánh giá');
      cfg.reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  // Một cửa hàng có thể được nhiều kho nối tới: chọn thêm kho thì nối kho đó vào cửa hàng, bỏ kho thì gỡ nối
  const mapLocations = async (changes: { locationId: string; pageId: number | null }[]): Promise<void> => {
    try {
      for (const c of changes) await api(`/pk/google-review/config/locations/${c.locationId}`, { method: 'PUT', body: { page_id: c.pageId } });
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      cfg.reload();
    }
  };
  const insertVar = (v: string): void => {
    const el = tplRef.current?.resizableTextArea?.textArea;
    const at = el ? [el.selectionStart, el.selectionEnd] : [tpl.length, tpl.length];
    const next = tpl.slice(0, at[0]) + v + tpl.slice(at[1]);
    if (next.length > data.template_max) return void message.warning('Mẫu đã đủ dài, không chèn thêm được');
    setTpl(next);
    window.setTimeout(() => { el?.focus(); el?.setSelectionRange(at[0] + v.length, at[0] + v.length); }, 0);
  };
  const saveBrand = async (): Promise<void> => {
    if (!cfg.data) return;
    try {
      await api('/pk/google-review/config/brand', { method: 'PUT', body: { name: (brandDraft?.name ?? cfg.data.brand.name).trim(), accent: brandDraft?.accent ?? cfg.data.brand.accent } });
      message.success('Đã lưu tên và màu của trang xin đánh giá');
      setBrandDraft(null);
      cfg.reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };
  // Logo và ảnh xem trước gửi nguyên tệp ảnh (png, jpg, webp tối đa 1 MB), máy chủ kiểm theo nội dung
  const uploadImage = async (kind: 'logo' | 'share-image', file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const res = await fetch(`/api/pk/google-review/config/brand/${kind}`, { method: 'PUT', headers: { 'X-Requested-With': 'fetch', 'Content-Type': file.type || 'image/png' }, body: file, credentials: 'same-origin' });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Không tải được ảnh');
      message.success(kind === 'logo' ? 'Đã đổi logo' : 'Đã đổi ảnh xem trước');
      cfg.reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      if (logoInput.current) logoInput.current.value = '';
      if (shareInput.current) shareInput.current.value = '';
    }
  };
  const removeImage = async (kind: 'logo' | 'share-image'): Promise<void> => {
    try {
      await api(`/pk/google-review/config/brand/${kind}`, { method: 'DELETE' });
      message.success(kind === 'logo' ? 'Đã gỡ logo' : 'Đã gỡ ảnh xem trước');
      cfg.reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };
  const saveOrigin = async (origin: string): Promise<void> => {
    try {
      await api('/pk/google-review/config/bridge-origin', { method: 'PUT', body: { origin } });
      message.success(origin.trim() ? 'Đã lưu tên miền của link gửi khách' : 'Đã bỏ tên miền riêng, link dùng địa chỉ botHub');
      setOriginDraft(null);
      cfg.reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };
  const setBridge = async (enabled: boolean): Promise<void> => {
    try {
      await api('/pk/google-review/config/bridge', { method: 'PUT', body: { enabled } });
      message.success(enabled ? 'Đã bật: lời xin đánh giá chèn link trang trung gian' : 'Đã tắt: lời xin đánh giá chèn link Google trực tiếp');
      cfg.reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };
  const copyBridge = (url: string): void => {
    navigator.clipboard.writeText(url).then(() => void message.success('Đã chép link gửi khách'), () => void message.error('Trình duyệt không cho chép, bôi đen link để chép'));
  };
  const locations = sapoLocations ?? [];
  const storeName = new Map(data.stores.map((s) => [s.id, s.name]));
  const storeCols: ColumnsType<StoreCfg> = [
    { title: 'Cửa hàng', dataIndex: 'name', width: 150, render: (n: string) => <span className="pk-rv-store" title={n}>{n}</span> },
    {
      title: <span>Kho nối tới <Hint title="Nhân viên có Kho chính là kho nào thì xin đánh giá cho cửa hàng nối với kho đó. Kho đang nối cửa hàng khác sẽ chuyển sang cửa hàng này khi chọn. Nhân viên chưa có Kho chính thì chọn ở tab Nhân viên (nút sửa ở cột Tài khoản Sapo)." /></span>,
      key: 'locations',
      width: 230,
      render: (_: unknown, s) => (
        <Select
          mode="multiple" showSearch optionFilterProp="label" maxTagCount="responsive" style={{ width: '100%' }} placeholder="Chưa nối kho" loading={!sapoLocations && !sapoError}
          value={locations.filter((l) => data.locations[l.id] === s.id).map((l) => l.id)}
          onChange={(next: string[]) => {
            const cur = locations.filter((l) => data.locations[l.id] === s.id).map((l) => l.id);
            void mapLocations([
              ...next.filter((id) => !cur.includes(id)).map((id) => ({ locationId: id, pageId: s.id as number | null })),
              ...cur.filter((id) => !next.includes(id)).map((id) => ({ locationId: id, pageId: null as number | null })),
            ]);
          }}
          options={locations.map((l) => {
            const other = data.locations[l.id];
            return { value: l.id, label: other && other !== s.id ? `${l.name} (đang nối: ${storeName.get(other) ?? '?'})` : l.name };
          })}
        />
      ),
    },
    {
      title: 'Link đánh giá',
      key: 'link',
      render: (_: unknown, s) => s.link
        ? (
          <div className="pk-rv-link">
            <Tag color={s.source === 'override' ? 'blue' : 'green'} bordered={false}>{s.source === 'override' ? 'Nhập tay' : 'Google'}</Tag>
            <a href={s.link} target="_blank" rel="noreferrer" className="pk-clip" title={s.link}>{s.link.replace(/^https:\/\//, '')}</a>
          </div>
        )
        : <Tag color="orange" bordered={false}>Chưa có link</Tag>,
    },
    {
      title: <>Ảnh khi gửi link <Hint title="Ảnh hiện trong khung xem trước của tin nhắn khi link cửa hàng này được gửi qua Messenger, Zalo. Nên là ảnh ngang 1200 × 630, tối đa 1 MB." /></>,
      key: 'share',
      width: 230,
      render: (_: unknown, s) => <StoreShareImage s={s} onSaved={cfg.reload} />,
    },
    {
      title: '',
      key: 'act',
      width: 150,
      render: (_: unknown, s) => (
        <div className="pk-rv-acts">
          <Button size="small" type="link" disabled={!s.bridge_url} onClick={() => copyBridge(s.bridge_url!)}>Chép link gửi khách</Button>
          <Button size="small" type="link" disabled={!s.bridge_url} href={s.bridge_url ? `${s.bridge_url}?xem=1` : undefined} target="_blank" rel="noreferrer">Xem thử</Button>
          <Popover
            trigger="click" placement="bottomRight" open={openLink === s.id} onOpenChange={(o) => setOpenLink(o ? s.id : null)} destroyTooltipOnHide
            title="Link đánh giá nhập tay" content={<div className="pk-rv-pop"><LinkRow s={s} onSaved={() => { setOpenLink(null); cfg.reload(); }} /><div className="pk-set-row-desc">Được dùng thay link từ Google.</div></div>}
          >
            <Button size="small" type="link">Nhập link tay</Button>
          </Popover>
        </div>
      ),
    },
  ];
  return (
    <div className="pk-rv">
      <Card className="pk-set-card" variant="borderless">
        <CardHead
          title="Lời xin đánh giá"
          desc="Nhân viên bấm nút trong khung chat để chèn lời này, đọc lại rồi mới gửi."
          hint="Hệ thống không tự gửi. Đánh giá Google về sau được tính vào điểm riêng của nhân viên ở Thống kê › Chấm điểm CS, không cộng vào điểm tổng."
        />
        <Input.TextArea ref={tplRef} rows={5} value={tpl} maxLength={data.template_max} onChange={(e) => setTpl(e.target.value)} />
        <div className="pk-rv-tplbar">
          <span className="pk-rv-vars">
            <span className="pk-set-row-desc">Bấm để chèn:</span>
            {([
              ['{xung_ho}', 'Anh, chị hoặc bạn, theo giới tính khách'],
              ['{ten_khach}', 'Tên khách'],
              ['{co_so}', 'Tên cửa hàng'],
              ['{link}', 'Link đánh giá. Bắt buộc có trong mẫu'],
            ] as const).map(([v, tip]) => (
              <Tooltip key={v} title={tip}><button type="button" className="pk-rv-chip" onClick={() => insertVar(v)}>{v}</button></Tooltip>
            ))}
          </span>
          <span className={tpl.length >= data.template_max ? 'pk-rv-count over' : 'pk-rv-count'}>{tpl.length}/{data.template_max}</span>
        </div>
        <div className="pk-set-row-desc">Không hứa quà hay giảm giá để đổi lấy đánh giá, không xin số sao cụ thể: Google cấm.</div>
        <div className="pk-rv-btns">
          <Button type="primary" loading={busy} disabled={tpl === data.template} onClick={() => void saveTemplate(tpl)}>Lưu mẫu</Button>
          <Button disabled={busy || data.template === data.default_template} onClick={() => void saveTemplate(null)}>Dùng mẫu mặc định</Button>
        </div>
      </Card>

      <Card className="pk-set-card" variant="borderless">
        <CardHead
          title="Cửa hàng"
          desc="Nối kho với cửa hàng Google và kiểm link đánh giá của từng cửa hàng."
          hint='Link mặc định lấy từ Google khi nối cửa hàng. Cửa hàng chưa có link thì nhập tay: mở Google Maps của cửa hàng, bấm "Viết bài đánh giá", chép đường dẫn. Chép link gửi khách rồi gửi vào Messenger hay Zalo cho chính mình để thử trên điện thoại.'
        />
        {sapoError && <Alert type="warning" showIcon message={sapoError} style={{ marginBottom: 8 }} />}
        {data.stores.length === 0 && <Alert type="info" showIcon style={{ marginBottom: 8 }} message="Chưa có cửa hàng Google nào. Nối Google Business ở trang Kết nối rồi quay lại." />}
        <Table size="small" rowKey="id" columns={storeCols} dataSource={data.stores} pagination={false} tableLayout="fixed" />
      </Card>

      <Card className="pk-set-card" variant="borderless">
        <CardHead title="Trang khách thấy khi bấm link" desc="Logo, tên và màu nút của trang khách mở ra khi bấm link." />
        <div className="pk-rv-two">
          <div className="pk-rv-form">
            <div className="pk-rv-field pk-rv-switch">
              <Switch checked={data.bridge_enabled} onChange={(v) => void setBridge(v)} />
              <span>Gửi khách link trang này thay cho link Google trực tiếp</span>
              <Hint title="Bật thì lời xin đánh giá chèn link trang này; tắt thì chèn link Google trực tiếp. Trong trình duyệt của app, trang đưa khách sang Google Maps hoặc trình duyệt máy; ngoài app thì chuyển thẳng tới Google. Chưa thử xong thì để tắt." />
            </div>
            <div className="pk-rv-field">
              <label className="pk-rv-label">Tên miền của link <Hint title="Không bắt buộc. Dùng tên miền riêng thay cho địa chỉ botHub, ví dụ https://review.tencongty.vn. Tên miền phải được trỏ về máy chủ botHub trước khi lưu." /></label>
              <div className="pk-rv-inline">
                <Input placeholder="Để trống = địa chỉ botHub" value={originDraft ?? data.bridge_origin} onChange={(e) => setOriginDraft(e.target.value)} />
                <Button disabled={originDraft === null || originDraft.trim() === data.bridge_origin} onClick={() => void saveOrigin(originDraft ?? '')}>Lưu tên miền</Button>
              </div>
            </div>
            <div className="pk-rv-field">
              <label className="pk-rv-label">Logo <Hint title="Nên là ảnh ngang nền trắng hoặc trong suốt (png, jpg, webp, tối đa 1 MB)." /></label>
              <div className="pk-rv-inline">
                {data.brand.logo_url && <img className="pk-rv-logo" src={data.brand.logo_url} alt="Logo" />}
                <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void uploadImage('logo', e.target.files?.[0])} />
                <Button onClick={() => logoInput.current?.click()}>{data.brand.logo_url ? 'Đổi logo' : 'Tải logo lên'}</Button>
                {data.brand.logo_url && <Button danger type="link" onClick={() => void removeImage('logo')}>Gỡ logo</Button>}
              </div>
            </div>
            <div className="pk-rv-field">
              <label className="pk-rv-label">Ảnh hiện khi gửi link <Hint title="Ảnh trong khung xem trước của tin nhắn khi nhân viên gửi link qua Messenger, Zalo. Nên là ảnh ngang 1200 × 630 (png, jpg, webp, tối đa 1 MB). Chưa có thì tin nhắn chỉ hiện tiêu đề và mô tả." /></label>
              <div className="pk-rv-inline">
                {data.brand.share_url && <img className="pk-rv-share" src={data.brand.share_url} alt="Ảnh xem trước" />}
                <input ref={shareInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void uploadImage('share-image', e.target.files?.[0])} />
                <Button onClick={() => shareInput.current?.click()}>{data.brand.share_url ? 'Đổi ảnh' : 'Tải ảnh lên'}</Button>
                {data.brand.share_url && <Button danger type="link" onClick={() => void removeImage('share-image')}>Gỡ ảnh</Button>}
              </div>
            </div>
            <div className="pk-rv-field">
              <label className="pk-rv-label">Tên thương hiệu và màu nút</label>
              <div className="pk-rv-inline">
                <Input maxLength={60} placeholder="Tên thương hiệu" value={brandDraft?.name ?? data.brand.name} onChange={(e) => setBrandDraft({ ...brandDraft, name: e.target.value })} />
                <input className="pk-rv-color" type="color" aria-label="Màu nút" value={(brandDraft?.accent ?? data.brand.accent).toLowerCase()} onChange={(e) => setBrandDraft({ ...brandDraft, accent: e.target.value.toUpperCase() })} />
                <span className="pk-rv-hex">{brandDraft?.accent ?? data.brand.accent}</span>
              </div>
              <div className="pk-rv-btns"><Button disabled={brandDraft === null} onClick={() => void saveBrand()}>Lưu tên và màu</Button></div>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
