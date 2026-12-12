// Cột danh sách 399px: ô tìm, 6 chấm thẻ + nút lọc thẻ, các dòng hội thoại cao 86px, cuộn tải thêm.
import { Badge, Button, Checkbox, Empty, Input, Popover, Radio, Segmented, Skeleton } from 'antd';
import { ArrowBendUpLeft, ChatCircleText, EnvelopeSimple, Funnel, MagnifyingGlass, Phone, ShoppingCart, Star } from '@phosphor-icons/react';
import { useState } from 'react';
import { PlatformLogo, platformStyle } from '../../pages/inbox/platform';
import type { Filters, Mode } from './filters';
import { PageFilter } from './page-filter';
import type { ConvRow, PkLabel } from './types';
import { UserAvatar } from '../user-avatar';
import { CustomerAvatar } from './customer-avatar';
import { fmtDayMonth, fmtListTime, labelColor, systemTags } from './utils';

// Thẻ hệ thống: cùng màu viền với viên thẻ ở dòng hội thoại (utils.systemTags)
const SYS = [
  { key: 'draft' as const, name: 'Nháp bot', color: '#1677ff' },
  { key: 'check' as const, name: 'Cần kiểm', color: '#f5222d' },
];

function TagFilter({ labels, f, onChange }: { labels: PkLabel[]; f: Filters; onChange: (f: Filters) => void }) {
  const [side, setSide] = useState<'in' | 'out'>('in');
  const [search, setSearch] = useState('');
  const ids = side === 'in' ? f.tagIn : f.tagOut;
  const sys = side === 'in' ? f.sysIn : f.sysOut;
  const shown = labels.filter((l) => l.name.toLowerCase().includes(search.trim().toLowerCase()));
  const flip = <T,>(arr: T[], v: T): T[] => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  return (
    <div className="pk-pop pk-tag-pop">
      <Segmented
        block size="small" value={side} onChange={(v) => setSide(v as 'in' | 'out')}
        options={[{ value: 'in', label: 'Có chứa thẻ' }, { value: 'out', label: 'Loại trừ thẻ' }]}
      />
      {side === 'in' && (
        <div className="pk-tag-mode">
          <span>Điều kiện</span>
          <Radio.Group size="small" value={f.tagMode} onChange={(e) => onChange({ ...f, tagMode: e.target.value as Mode })} options={[{ value: 'or', label: 'HOẶC' }, { value: 'and', label: 'VÀ' }]} />
        </div>
      )}
      <Input size="small" allowClear prefix={<MagnifyingGlass size={14} />} placeholder="Tìm kiếm thẻ" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="pk-tag-list">
        <Checkbox checked={f.noTag} onChange={(e) => onChange({ ...f, noTag: e.target.checked })}>Không gắn thẻ</Checkbox>
        {SYS.map((s) => (
          <Checkbox key={s.key} checked={sys.includes(s.key)} onChange={() => onChange(side === 'in' ? { ...f, sysIn: flip(f.sysIn, s.key) } : { ...f, sysOut: flip(f.sysOut, s.key) })}>
            <span className="pk-chip pk-chip-sys" style={{ borderColor: s.color, color: s.color }}>{s.name}</span>
          </Checkbox>
        ))}
        {shown.map((l) => (
          <Checkbox key={l.id} checked={ids.includes(l.id)} onChange={() => onChange(side === 'in' ? { ...f, tagIn: flip(f.tagIn, l.id) } : { ...f, tagOut: flip(f.tagOut, l.id) })}>
            <span className="pk-chip" style={{ background: labelColor(l) }}>{l.name}</span>
          </Checkbox>
        ))}
      </div>
    </div>
  );
}

interface RowProps {
  c: ConvRow;
  selected: boolean;
  merged: boolean;
  me: number;
  showAssignee: boolean;
  showViewer: boolean;
  fullTagName: boolean;
  onPick: (id: number) => void;
}

function Row({ c, selected, merged, me, showAssignee, showViewer, fullTagName, onPick }: RowProps) {
  const sys = systemTags(c);
  const waiting = c.status === 'staff' && c.assignee_user_id === null;
  const lateWait = waiting && c.waiting_since !== null && Date.now() - new Date(c.waiting_since).getTime() >= 15 * 60_000;
  const viewers = showViewer ? c.viewers : [];
  // Đánh giá 1–3 sao chưa có câu trả lời công khai: tô nền thẻ theo mức sao để nổi giữa danh sách
  const lowReview = c.review_stars !== null && c.review_stars <= 3 && c.review_open ? ` rv-${c.review_stars}` : '';
  return (
    <button
      type="button" className={`pk-row${selected ? ' sel' : ''}${c.unread > 0 ? ' unread' : ''}${viewers.length > 0 ? ' has-viewing' : ''}${lowReview}`} onClick={() => onPick(c.id)}
      style={merged ? { boxShadow: `inset 4px 0 0 ${platformStyle(c.platform).bar}` } : undefined}
      aria-current={selected ? 'true' : undefined} title={c.customer_name ?? 'Khách chưa rõ tên'}
    >
      <Badge count={c.unread} className="pk-row-ava-wrap">
        <CustomerAvatar name={c.customer_name} src={c.customer_avatar_url} size="row" />
        {/* Logo sàn ở góc ảnh đại diện: nhìn là biết khách nhắn kênh nào. Dòng thẻ không còn tem gian (bỏ 08/12), nên ký hiệu và tên gian nằm ở chú giải khi rê chuột vào logo */}
        <span className="pk-row-ava-plat" title={[platformStyle(c.platform).label, c.page_code, c.page_name].filter(Boolean).join(' · ')}><PlatformLogo platform={c.platform} size={16} /></span>
      </Badge>
      <span className="pk-row-main">
        <span className="pk-row-top">
          <span className="pk-row-name">{c.customer_name ?? 'Khách chưa rõ tên'}</span>
          {/* Sao nằm sát sau tên khách, giờ nhắn tin đẩy về mép phải */}
          {c.starred && <Star className="pk-row-star" size={14} weight="fill" color="#faad14" aria-label="Đã gắn sao" />}
          <span className="pk-row-time">{fmtListTime(c.last_message_at)}</span>
        </span>
        <span className="pk-row-prev">
          {c.last_from_page && <ArrowBendUpLeft size={16} weight="bold" className="pk-row-arrow" aria-label="Trang đã trả lời" />}
          <span className="pk-clip">{c.last_preview || <span className="pk-dim">[Ảnh, nhãn dán hoặc thẻ sản phẩm]</span>}</span>
        </span>
        <span className="pk-row-chips">
          <span className="pk-row-tags">
            {c.review_stars !== null && (
              <span className={`pk-chip pk-chip-stars${c.review_stars <= 3 ? ` s${c.review_stars}` : ''}`} title={`Đánh giá ${c.review_stars} sao${c.review_stars <= 3 ? (c.review_open ? ', chưa có câu trả lời công khai' : ', đã trả lời') : ''}`}>
                ★ {c.review_stars}
              </span>
            )}
            {waiting && <span className={`pk-chip pk-chip-state${lateWait ? ' late' : ''}`}>Chờ nhân viên</span>}
            {c.status === 'closed' && <span className="pk-chip pk-chip-state done">Đã xong</span>}
            {c.blocked_at && <span className="pk-chip pk-chip-state late">Đã chặn</span>}
            {c.spam_reported_at && <span className="pk-chip pk-chip-state">Spam</span>}
            {sys.map((s) => <span key={s.key} className="pk-chip pk-chip-sys" style={{ borderColor: s.color, color: s.color }}>{s.name}</span>)}
            {c.labels.map((l) => (
              <span key={l.id} className={`pk-chip${fullTagName ? ' full' : ''}`} style={{ background: labelColor(l) }} title={l.name}>{l.name}</span>
            ))}
          </span>
          {showAssignee && c.assignee ? (
            <span className="pk-row-people">
              <span className="pk-clip" title="Người phụ trách chính"><UserAvatar userId={c.assignee_user_id} name={c.assignee} size={14} badge={8} style={{ marginRight: 4 }} />{c.assignee_user_id === me ? 'Bạn' : c.assignee}</span>
            </span>
          ) : null}
        </span>
        {viewers.length > 0 && <span className="pk-row-viewing pk-clip" title={`Đang xem: ${viewers.join(', ')}`}>đang xem: {viewers.join(', ')}</span>}
      </span>
      {/* Cụm biểu tượng, không chữ: giỏ hàng, điện thoại (màu theo Sapo), loại hội thoại, Ad (05/12) */}
      <span className="pk-row-icons">
        {c.has_order && (() => {
          // Có đơn Sapo đã đồng bộ: hiện số đơn và ngày gần nhất; chỉ có đơn botHub hoặc thẻ đơn sàn thì giữ chữ cũ
          const tip = c.order_count > 0 ? `${c.order_count} đơn trên Sapo${c.last_order_at ? ` · gần nhất ${fmtDayMonth(c.last_order_at)}` : ''}` : 'Đã có đơn hàng';
          // Khách đã có đơn trên Sapo: số đơn là số đỏ ở góc giỏ hàng, không kèm chữ, để cụm biểu tượng không đè lên tên người phụ trách (07/12)
          return <span className="pk-row-ico is-order" role="img" aria-label={tip} title={tip}><ShoppingCart size={16} weight="fill" />{c.order_count > 0 && <b className="pk-row-orders">{c.order_count > 99 ? '99+' : c.order_count}</b>}</span>;
        })()}
        {c.has_phone && <span className="pk-row-ico is-phone" role="img" aria-label="Có số điện thoại" title="Có số điện thoại"><Phone size={16} weight="fill" /></span>}
        {/* Loại hội thoại: viên màu chỉ có biểu tượng, không chữ. Inbox phong bì xanh, Comment bong bóng cam; chưa đọc thì nền đậm (05/12) */}
        <span className={`pk-row-kind ${c.source === 'comment' ? 'is-comment' : 'is-inbox'}`} role="img" aria-label={c.source === 'comment' ? 'Bình luận' : 'Tin nhắn'} title={c.source === 'comment' ? 'Comment' : 'Inbox'}>
          {c.source === 'comment' ? <ChatCircleText size={18} weight="fill" aria-hidden /> : <EnvelopeSimple size={18} weight="fill" aria-hidden />}
        </span>
        {c.from_ad && <span className="pk-row-ad" role="img" aria-label="Khách từ quảng cáo" title={`Khách từ quảng cáo${c.ad_title ? `: ${c.ad_title}` : ''}`}>Ad</span>}
      </span>
    </button>
  );
}

interface Props {
  rows: ConvRow[];
  loading: boolean;
  error: string | null;
  loadingMore: boolean;
  loadMore: () => void;
  onReload: () => void;
  selected: number | null;
  onPick: (id: number) => void;
  filters: Filters;
  onFilters: (f: Filters) => void;
  labels: PkLabel[];
  merged: boolean;
  me: number;
  showAssignee: boolean;
  showViewer: boolean;
  fullTagName: boolean;
}

export function ConvList({ rows, loading, error, loadingMore, loadMore, onReload, selected, onPick, filters, onFilters, labels, merged, me, showAssignee, showViewer, fullTagName }: Props) {
  const tagCount = filters.tagIn.length + filters.tagOut.length + filters.sysIn.length + filters.sysOut.length + (filters.noTag ? 1 : 0);
  return (
    <section className="pk-list" aria-label="Danh sách hội thoại">
      <div className="pk-list-head">
        <PageFilter />
        <Input
          className="pk-search" allowClear prefix={<MagnifyingGlass size={20} />} placeholder="Tìm kiếm" value={filters.q}
          onChange={(e) => onFilters({ ...filters, q: e.target.value })} aria-label="Tìm theo tên, nội dung, số điện thoại, email"
        />
        <span className="pk-dots" role="group" aria-label="Lọc nhanh theo thẻ">
          {labels.slice(0, 6).map((l) => {
            const on = filters.tagIn.length === 1 && filters.tagIn[0] === l.id;
            return (
              <button
                key={l.id} type="button" title={l.name} aria-label={`Lọc thẻ ${l.name}`} aria-pressed={on} className={`pk-dot${on ? ' on' : ''}`}
                style={{ background: on ? labelColor(l) : `color-mix(in srgb, ${labelColor(l)} 30%, #fff)` }}
                onClick={() => onFilters({ ...filters, tagIn: on ? [] : [l.id], tagOut: [], noTag: false, sysIn: [], sysOut: [] })}
              />
            );
          })}
          <Popover trigger="click" placement="bottomRight" arrow={false} content={<TagFilter labels={labels} f={filters} onChange={onFilters} />}>
            <span className="pk-tagbtn-wrap">
              <Badge count={tagCount} size="small" color="#1677ff">
                <button type="button" className="pk-tagbtn" aria-label="Lọc theo thẻ"><Funnel size={16} weight="fill" /></button>
              </Badge>
            </span>
          </Popover>
        </span>
      </div>
      <div className="pk-kind-bar" role="group" aria-label="Lọc Inbox hoặc Comment">
          <Segmented
            className="pk-kind-tabs" block size="small"
            value={filters.kind ?? 'all'}
            onChange={(v) => onFilters(v === 'comment' ? { ...filters, kind: 'comment', comment: filters.comment ?? 'all' } : { ...filters, kind: v === 'message' ? 'message' : null, comment: null, ...(v === 'message' && filters.source === 'post' ? { source: null, sourceIds: [] } : {}) })}
            options={[
              { value: 'all', label: 'Tất cả' },
              { value: 'message', label: <span className="pk-kind-opt"><EnvelopeSimple size={14} weight="fill" />Inbox</span> },
              { value: 'comment', label: <span className="pk-kind-opt"><ChatCircleText size={14} weight="fill" />Comment</span> },
            ]}
          />
      </div>
      <div
        className="pk-list-body"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) loadMore();
        }}
      >
        {loading && Array.from({ length: 6 }, (_, i) => <div key={i} className="pk-row-skel"><Skeleton active avatar paragraph={{ rows: 1 }} title={false} /></div>)}
        {error && (
          <div className="pk-list-note" role="alert">
            {error} <Button size="small" type="link" onClick={onReload}>Thử lại</Button>
          </div>
        )}
        {!loading && !error && rows.length === 0 && <Empty className="pk-list-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="Không có hội thoại nào khớp bộ lọc" />}
        {rows.map((c) => <Row key={c.id} c={c} selected={c.id === selected} merged={merged} me={me} showAssignee={showAssignee} showViewer={showViewer} fullTagName={fullTagName} onPick={onPick} />)}
        {loadingMore && <div className="pk-list-note">Đang tải thêm…</div>}
      </div>
    </section>
  );
}
