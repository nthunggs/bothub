// Bảng gian của một nền tảng: công tắc bot, chế độ từng loại tin, bot áp dụng, nút ⋯ (làm mới logo, ngắt kết nối); bấm mũi tên đầu dòng để mở chi tiết.
// Cột chế độ mà mọi gian trong bảng đều không dùng được thì ẩn; gian lẻ không dùng được thì hiện dấu gạch, rê chuột xem lý do.
import { Button, Dropdown, Input, Select, Switch, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { DotsThree } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { api, errMsg } from '../../api';
import { capsOf, timeAgo } from '../../lib';
import type { BackfillJob, Bot, Mode, PageItem } from '../../types';
import { PageLogoImg, pageLogoSrc } from '../page-avatar-img';
import { ModeSelect, useNotify } from './bot-kit';

export type ModeField = 'mode_inbox' | 'mode_comment' | 'mode_private_reply';

interface Props {
  pages: PageItem[];
  bots: Bot[];
  isAdmin: boolean;
  onToggle: (p: PageItem, enabled: boolean) => void;
  onMode: (p: PageItem, field: ModeField, mode: Mode) => void;
  onBot: (p: PageItem, botId: number | null) => void;
  onDisconnect: (p: PageItem) => void;
  /** Quản trị chuyển gian còn ghi kênh nhận tin cũ sang app Meta */
  /** Quản trị đặt hoặc bỏ ký hiệu gian (null = bỏ) */
  onCode: (p: PageItem, code: string | null) => void;
  /** Quản trị mở hộp đổi logo của gian (không truyền = ẩn nút) */
  onLogo?: (p: PageItem) => void;
  /** Việc kéo lịch sử gần nhất theo mã gian (chỉ Quản trị có) */
  backfills?: Record<number, BackfillJob>;
  /** Quản trị bấm "Kéo lịch sử 7 ngày" (không truyền = ẩn nút) */
  onBackfill?: (p: PageItem) => void;
  /** Quản trị bật, tắt bot tư vấn và tạo đơn của gian (không truyền = chỉ xem) */
  onOrderBot?: (p: PageItem, enabled: boolean) => void;
  /** Quản trị chọn kho Sapo cho đơn của bot tạo đơn (null = bỏ chọn) */
  onSapoLocation?: (p: PageItem, locationId: string | null) => void;
  /** Quản trị lưu mẫu tin xác nhận đơn hàng của gian (null = dùng mẫu mặc định) */
  onOrderConfirm?: (p: PageItem, text: string | null) => Promise<unknown> | void;
  /** Gian đang được chọn để áp bot hàng loạt (không truyền = không có ô chọn) */
  selectedIds?: number[];
  onSelect?: (ids: number[]) => void;
}

/** Chọn kho Sapo: danh sách kho tải từ Sapo khi mở ô chọn (qua máy chủ bot). */
function SapoLocationSelect({ page: p, onChange }: { page: PageItem; onChange?: (p: PageItem, id: string | null) => void }) {
  const toast = useNotify();
  const [opts, setOpts] = useState<{ id: string; name: string }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const load = (): void => {
    if (opts || loading) return;
    setLoading(true);
    api<{ locations: { id: string; name: string }[] }>(`/pages/${p.id}/sapo-locations`)
      .then((r) => setOpts(r.locations))
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => setLoading(false));
  };
  const options = (opts ?? []).map((o) => ({ value: o.id, label: `${o.name} (${o.id})` }));
  if (p.sapo_location_id && !options.some((o) => o.value === p.sapo_location_id)) options.unshift({ value: p.sapo_location_id, label: `Kho ${p.sapo_location_id}` });
  return (
    <Select
      style={{ width: 300 }} allowClear placeholder="Chưa chọn kho (nút Duyệt sẽ từ chối)" aria-label={`Kho Sapo cho đơn bot của ${p.name}`}
      value={p.sapo_location_id ?? undefined} disabled={!onChange} loading={loading} onOpenChange={(o) => o && load()}
      options={options} onChange={(v) => onChange?.(p, (v as string | undefined) ?? null)}
    />
  );
}

/** Mẫu tin xác nhận gửi khách sau thẻ đơn hàng: một ô chữ, bấm Lưu mới ghi (trống = mẫu mặc định). */
function OrderConfirmText({ page: p, onSave }: { page: PageItem; onSave?: (p: PageItem, text: string | null) => Promise<unknown> | void }) {
  const [text, setText] = useState(p.order_confirm_text ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(p.order_confirm_text ?? ''), [p.order_confirm_text]);
  const dirty = text.trim() !== (p.order_confirm_text ?? '');
  return (
    <div style={{ maxWidth: 520 }}>
      <Input.TextArea
        value={text} maxLength={1000} showCount autoSize={{ minRows: 3, maxRows: 8 }} disabled={!onSave} aria-label={`Tin xác nhận đơn hàng của ${p.name}`}
        placeholder="{ten_shop} gửi anh/chị {ten} đơn hàng {ma_don}, tổng {tong_tien}. Giao đến: {dia_chi}. Anh/chị kiểm tra lại thông tin và xác nhận giúp shop nhé!"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="pk-bot-muted">Chỗ điền: {'{ten}'} tên khách, {'{ma_don}'} mã đơn Sapo, {'{tong_tien}'} tổng tiền, {'{dia_chi}'} địa chỉ, {'{ten_shop}'} tên cửa hàng trên Sapo (không có thì tên gian), {'{ten_gian}'} tên gian trong botHub. Để trống thì dùng mẫu mặc định (gợi ý trong ô).</div>
      {onSave && (
        <Button size="small" type="primary" style={{ marginTop: 6 }} disabled={!dirty} loading={busy}
          onClick={() => { setBusy(true); void Promise.resolve(onSave(p, text.trim() || null)).finally(() => setBusy(false)); }}>Lưu</Button>
      )}
    </div>
  );
}

/** Gian cầu nối đã có lệnh danh sách hội thoại (cùng danh sách với BACKFILL_SOURCES ở máy chủ). */
export const canBackfill = (p: PageItem): boolean => p.channel_kind === 'shopee' && p.platform === 'shopee';

export function backfillText(j: BackfillJob | undefined): string {
  if (!j) return 'Chưa kéo lần nào';
  if (j.status === 'queued') return `Đang chờ kéo ${j.days} ngày`;
  if (j.status === 'running') return `Đang kéo lịch sử ${j.days} ngày…`;
  if (j.status === 'failed') return `Lỗi: ${j.error ?? 'không rõ nguyên nhân'}`;
  return `Xong ${j.conversations} hội thoại, ${j.messages} tin (${j.days} ngày)${j.error ? `. ${j.error}` : ''}`;
}

/** Cùng quy tắc với hub: SP·GVN = 2–3 chữ hoa, dấu chấm giữa (·), 2–8 chữ hoa hoặc số. */
const CODE_RE = /^[A-Z]{2,3}·[A-Z0-9]{2,10}$/;


function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="pk-bot-detail-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function PageDetail({ page: p, isAdmin, onCode, backfills, onBackfill, onOrderBot, onSapoLocation, onOrderConfirm }: Pick<Props, 'isAdmin' | 'onCode' | 'backfills' | 'onBackfill' | 'onOrderBot' | 'onSapoLocation' | 'onOrderConfirm'> & { page: PageItem }) {
  const [codeDraft, setCodeDraft] = useState(p.code ?? '');
  useEffect(() => setCodeDraft(p.code ?? ''), [p.code]);
  const codeNorm = codeDraft.trim().toUpperCase().replace(/[.•]/g, '·');
  const codeValid = codeNorm === '' || CODE_RE.test(codeNorm);
  const metaCapable = p.platform === 'facebook' || p.platform === 'instagram';

  return (
    <div className="pk-bot-page-detail">
      <dl className="pk-bot-detail">
        <Row label="Hôm nay">
          <span className="pk-bot-num">{p.today_total} tin khách · {p.today_drafted} nháp · {p.today_sent} đã gửi · {p.today_handoff} chuyển người</span>
        </Row>
        <Row label="Kết nối">
          Tin cuối {timeAgo(p.last_event_at)} · mã page <span className="pk-bot-num">{p.pancake_page_id}</span>
        </Row>
        {metaCapable && (
          <Row label="Nhận tin qua">
            App Meta{p.external_id && <> · id Meta <span className="pk-bot-num">{p.external_id}</span></>}
          </Row>
        )}
        <Row label="Ký hiệu gian">
          {isAdmin ? (
            <span className="pk-bot-copy-row">
              <Input style={{ width: 160, flex: 'none' }} value={codeDraft} placeholder="SP·GVN" maxLength={14} aria-label={`Ký hiệu gian của ${p.name}`} status={codeValid ? undefined : 'error'} onChange={(e) => setCodeDraft(e.target.value)} />
              <Button disabled={!codeValid || codeNorm === (p.code ?? '')} onClick={() => onCode(p, codeNorm || null)}>
                Lưu
              </Button>
              {!codeValid && <small className="pk-bot-bad">Dạng FB·ABC: 2–3 chữ hoa, dấu ·, rồi 2–8 chữ hoa hoặc số. Nếu dùng hub, đặt trùng ký hiệu gian ở hub.</small>}
            </span>
          ) : (
            <span className="pk-bot-num">{p.code ?? 'Chưa đặt'}</span>
          )}
        </Row>
        {isAdmin && onBackfill && canBackfill(p) && (
          <Row label="Lịch sử hội thoại">
            <span className="pk-bot-copy-row">
              <Button disabled={backfills?.[p.id]?.status === 'queued' || backfills?.[p.id]?.status === 'running'} onClick={() => onBackfill(p)}>
                Kéo lịch sử 7 ngày
              </Button>
              <span className={backfills?.[p.id]?.status === 'failed' ? 'pk-bot-bad' : 'pk-bot-muted'}>{backfillText(backfills?.[p.id])}</span>
            </span>
          </Row>
        )}
        <Row label="Bot tư vấn và tạo đơn">
          <span className="pk-bot-copy-row">
            <Switch checked={p.order_bot} disabled={!onOrderBot} aria-label={`Bot tư vấn và tạo đơn của ${p.name}`} onChange={(v) => onOrderBot?.(p, v)} />
            <span className="pk-bot-muted">
              {p.order_bot ? 'Bật: bot mới tra sản phẩm, giá, tồn, dựng đơn nháp, trả lời cả bình luận; soạn nháp hay tự gửi theo cột Inbox, Comment ở trên; đơn Sapo chỉ tạo khi nhân viên bấm Duyệt' : 'Tắt (gian dùng bot cũ)'}
            </span>
          </span>
        </Row>
        {p.order_bot && (
          <Row label="Kho Sapo cho đơn của bot">
            <SapoLocationSelect page={p} onChange={isAdmin ? onSapoLocation : undefined} />
          </Row>
        )}
        <Row label="Tin xác nhận đơn hàng">
          <OrderConfirmText page={p} onSave={isAdmin ? onOrderConfirm : undefined} />
        </Row>
      </dl>
    </div>
  );
}

export function PageTable({ pages, bots, isAdmin, onToggle, onMode, onBot, onDisconnect, onCode, onLogo, backfills, onBackfill, onOrderBot, onSapoLocation, onOrderConfirm, selectedIds, onSelect }: Props) {
  const lockedByRole = !isAdmin;
  const modeCol = (title: string, field: ModeField, cap: (p: PageItem) => string | null, what: string): ColumnsType<PageItem>[number] | null => {
    // Mọi gian trong bảng đều không dùng loại tin này (ví dụ Shopee không có nhắn riêng): ẩn cả cột
    if (pages.length > 0 && pages.every((p) => cap(p))) return null;
    return {
      title,
      key: field,
      width: 124,
      render: (_, p) => {
        const locked = cap(p);
        if (locked) return <Tooltip title={locked}><span className="pk-bot-na" aria-label={locked}>—</span></Tooltip>;
        return <ModeSelect label={`${what} của ${p.name}`} value={p[field]} disabled={!p.enabled} onChange={(m) => onMode(p, field, m)} />;
      },
    };
  };
  const rowMenu = (p: PageItem) => ({
    items: [
      ...(onLogo ? [{ key: 'logo', label: p.channel_kind === 'meta' ? 'Làm mới tên và logo' : 'Đổi logo' }] : []),
      ...(isAdmin ? [{ key: 'disconnect', danger: true, label: 'Ngắt kết nối gian này' }] : []),
    ],
    onClick: ({ key }: { key: string }) => (key === 'logo' ? onLogo?.(p) : onDisconnect(p)),
  });
  const columns: ColumnsType<PageItem> = [
    {
      title: 'Gian',
      key: 'name',
      render: (_, p) => (
        <div className="pk-bot-page-cell">
          <span className="pk-logo-tile" style={{ width: 36, height: 36, fontSize: 15 }}>
            <PageLogoImg src={pageLogoSrc(p)}>{([...p.name.trim()][0] ?? '?').toUpperCase()}</PageLogoImg>
          </span>
          <div className="pk-bot-cell-main">
            <strong className="pk-bot-ellipsis" title={p.name}>{p.name}</strong>
            <span className="pk-bot-cell-sub">
              {p.code && <span className="pk-bot-num">{p.code} · </span>}
              Tin cuối {timeAgo(p.last_event_at)}
            </span>
          </div>
        </div>
      ),
    },
    {
      title: 'Bot',
      key: 'enabled',
      width: 64,
      render: (_, p) => (
        <span title={lockedByRole ? 'Chỉ xem: chỉ Quản trị đổi được' : undefined}>
          <Switch checked={p.enabled} disabled={lockedByRole} aria-label={`Bật bot cho ${p.name}`} onChange={(v) => onToggle(p, v)} />
        </span>
      ),
    },
    ...[
      modeCol('Inbox', 'mode_inbox', (p) => capsOf(p.platform).inbox, 'Chế độ inbox'),
      modeCol('Comment', 'mode_comment', (p) => capsOf(p.platform).comment, 'Chế độ comment'),
      modeCol('Nhắn riêng', 'mode_private_reply', (p) => capsOf(p.platform).privateReply, 'Nhắn riêng người comment'),
    ].filter((c): c is ColumnsType<PageItem>[number] => c !== null),
    {
      title: 'Bot áp dụng',
      key: 'bot',
      width: 180,
      fixed: 'right',
      render: (_, p) => (
        <Select
          className={p.bot_id ? undefined : 'pk-bot-nobot'}
          style={{ width: '100%' }}
          aria-label={`Bot áp dụng cho ${p.name}`}
          value={p.bot_id ?? ''}
          disabled={lockedByRole}
          onChange={(v) => onBot(p, v === '' ? null : Number(v))}
          options={[{ value: '', label: 'Chưa chọn bot' }, ...bots.map((b) => ({ value: b.id as number | string, label: b.name }))]}
        />
      ),
    },
    {
      title: '',
      key: 'more',
      width: 52,
      fixed: 'right',
      render: (_, p) =>
        rowMenu(p).items.length > 0 && (
          <Dropdown trigger={['click']} menu={rowMenu(p)}>
            <Button type="text" aria-label={`Thao tác khác với ${p.name}`} icon={<DotsThree size={20} weight="bold" />} />
          </Dropdown>
        ),
    },
  ];
  return (
    <div className="pk-bot-table">
      <Table<PageItem>
        rowKey="id"
        size="middle"
        columns={columns}
        dataSource={pages}
        pagination={false}
        scroll={{ x: 'max-content' }}
        rowSelection={onSelect ? { selectedRowKeys: selectedIds ?? [], onChange: (keys) => onSelect(keys.map(Number)), columnWidth: 40 } : undefined}
        expandable={{ expandedRowRender: (p) => <PageDetail page={p} isAdmin={isAdmin} onCode={onCode} backfills={backfills} onBackfill={onBackfill} onOrderBot={onOrderBot} onSapoLocation={onSapoLocation} onOrderConfirm={onOrderConfirm} /> }}
      />
    </div>
  );
}

export const StatusTag = ({ page }: { page: PageItem }) =>
  <Tag color={page.enabled ? 'green' : 'default'}>{page.enabled ? 'Đang chạy' : 'Đang tắt'}</Tag>;
