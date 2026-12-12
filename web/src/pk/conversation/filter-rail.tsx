// Dải lọc dọc 52px bên trái: đúng 11 nút theo thứ tự và chú giải của Pancake, kết hợp được với nhau.
import { Button, Checkbox, Empty, Input, Popover, Radio, Tabs, Tooltip } from 'antd';
import {
  Article, BellRinging, BellSlash, CalendarBlank, ChatCircleText, ChatsCircle, ClockCountdown, EnvelopeSimple, EyeSlash,
  Phone, PhoneSlash, SpeakerHigh, SpeakerSlash, Star, UsersThree,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useApi } from '../../api';
import { UserAvatar } from '../user-avatar';
import type { CommentFilter, Filters, Mode, UnansweredFilter } from './filters';
import type { StaffItem } from './types';

interface Props {
  filters: Filters;
  onChange: (f: Filters) => void;
  total: number | null;
  pageQuery: string;
  muted: boolean;
  onToggleMute: () => void;
  notifyOn: boolean;
  onToggleNotify: () => void;
}

const ICON = 24;
const W = 'fill' as const;

function RailButton({ icon, on, tip, onClick, disabled }: { icon: ReactNode; on?: boolean; tip: ReactNode; onClick?: () => void; disabled?: boolean }) {
  return (
    <Tooltip title={tip} placement="right" mouseEnterDelay={0.2}>
      <button type="button" className={`pk-rail-btn${on ? ' on' : ''}`} onClick={onClick} disabled={disabled} aria-label={typeof tip === 'string' ? tip : undefined} aria-pressed={on}>
        {icon}
      </button>
    </Tooltip>
  );
}

/** Nút mở bảng nổi nền tối khi rê chuột (nút 1, 3, 8). */
function HoverMenu({ icon, on, tip, content, onClick }: { icon: ReactNode; on: boolean; tip?: string; content: ReactNode; onClick: () => void }) {
  return (
    <Popover content={content} placement="right" trigger="hover" overlayClassName="pk-dark-pop" mouseEnterDelay={0.15}>
      <button type="button" className={`pk-rail-btn${on ? ' on' : ''}`} onClick={onClick} aria-label={tip} aria-pressed={on}>
        {icon}
      </button>
    </Popover>
  );
}

const COMMENT_ITEMS: { v: CommentFilter; t: string }[] = [
  { v: 'all', t: 'Tất cả' },
  { v: 'no_dm', t: 'Chưa gửi tin nhắn riêng' },
  { v: 'order_marked', t: 'Đã đánh dấu tạo đơn hàng' },
  { v: 'livestream', t: 'Đến từ livestream' },
  { v: 'not_livestream', t: 'Không đến từ livestream' },
];
const MESSAGE_AI_ITEMS = ['AI đang xử lý', 'AI đã tắt', 'AI đã chuyển tiếp'];
const UNANSWERED_ITEMS:{ v: UnansweredFilter; t: string }[] = [
  { v: 'newest', t: 'Giảm dần theo thời gian' },
  { v: 'longest', t: 'Đợi phản hồi lâu nhất' },
  { v: 'read', t: 'Đã đọc nhưng chưa trả lời' },
  { v: 'near_due', t: 'Sắp quá hạn của sàn' },
];

const pad = (n: number): string => String(n).padStart(2, '0');
const toLocalInput = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function TimeFilter({ f, onApply, onClose }: { f: Filters; onApply: (next: Partial<Filters>) => void; onClose: () => void }) {
  const [field, setField] = useState<'created' | 'updated'>(f.timeField);
  const [from, setFrom] = useState(f.from ? toLocalInput(new Date(f.from)) : '');
  const [to, setTo] = useState(f.to ? toLocalInput(new Date(f.to)) : '');
  const preset = (days: number, single?: 'yesterday'): void => {
    const today = startOfDay(new Date());
    if (single === 'yesterday') {
      setFrom(toLocalInput(new Date(today.getTime() - 86_400_000)));
      setTo(toLocalInput(new Date(today.getTime() - 60_000)));
    } else {
      setFrom(toLocalInput(new Date(today.getTime() - days * 86_400_000)));
      setTo(toLocalInput(new Date()));
    }
  };
  const valid = from !== '' || to !== '';
  return (
    <div className="pk-pop pk-time-pop">
      <div className="pk-pop-title">Lọc theo khoảng thời gian</div>
      <Radio.Group optionType="button" size="small" value={field} onChange={(e) => setField(e.target.value as 'created' | 'updated')} options={[{ value: 'created', label: 'Thời gian tạo' }, { value: 'updated', label: 'Thời gian cập nhật' }]} />
      <div className="pk-time-presets">
        <Button size="small" type="text" onClick={() => preset(0)}>Hôm nay</Button>
        <Button size="small" type="text" onClick={() => preset(0, 'yesterday')}>Hôm qua</Button>
        <Button size="small" type="text" onClick={() => preset(7)}>7 ngày trước</Button>
        <Button size="small" type="text" onClick={() => preset(30)}>30 ngày trước</Button>
        <Button size="small" type="text" onClick={() => preset(90)}>90 ngày trước</Button>
      </div>
      <label className="pk-time-field">Từ<input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="pk-time-field">Đến<input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <div className="pk-pop-foot">
        <Button size="small" onClick={() => { onApply({ from: null, to: null }); onClose(); }}>Bỏ qua</Button>
        <Button
          size="small" type="primary" disabled={!valid}
          onClick={() => {
            const iso = (s: string): string | null => (s && !Number.isNaN(new Date(s).getTime()) ? new Date(s).toISOString() : null);
            onApply({ timeField: field, from: iso(from), to: iso(to) });
            onClose();
          }}
        >
          Lọc
        </Button>
      </div>
    </div>
  );
}

function SourceFilter({ f, pageQuery, onApply, onClose }: { f: Filters; pageQuery: string; onApply: (next: Partial<Filters>) => void; onClose: () => void }) {
  const [tab, setTab] = useState<'post' | 'ads' | 'website'>(f.source ?? 'post');
  const [picked, setPicked] = useState<string[]>(f.source === 'ads' ? [] : f.sourceIds);
  const [pickedAds, setPickedAds] = useState<string[]>(f.source === 'ads' ? f.sourceIds : []);
  const [mode, setMode] = useState<Mode>(f.sourceMode);
  const [search, setSearch] = useState('');
  const { data } = useApi<{ sources: { id: string; n: number }[]; ads?: { id: string; title: string | null; n: number }[] }>('/pk/conversation/sources');
  void pageQuery;
  const list = (data?.sources ?? []).filter((s) => s.id.toLowerCase().includes(search.trim().toLowerCase()));
  const needle = search.trim().toLowerCase();
  const adList = (data?.ads ?? []).filter((a) => a.id.toLowerCase().includes(needle) || (a.title ?? '').toLowerCase().includes(needle));
  const empty = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có nội dung" />;
  return (
    <div className="pk-pop pk-source-pop">
      <Tabs
        size="small" activeKey={tab} onChange={(k) => setTab(k as typeof tab)}
        items={[
          {
            key: 'post', label: 'Nguồn bài viết',
            children: (
              <div className="pk-source-body">
                <Input size="small" placeholder="Tìm kiếm" allowClear value={search} onChange={(e) => setSearch(e.target.value)} />
                <div className="pk-source-list">
                  {list.length === 0 ? empty : (
                    <Checkbox.Group value={picked} onChange={(v) => setPicked(v as string[])} className="pk-vertical">
                      {list.map((s) => <Checkbox key={s.id} value={s.id}><span className="pk-clip">{s.id}</span> <span className="pk-dim">({s.n})</span></Checkbox>)}
                    </Checkbox.Group>
                  )}
                </div>
                <Radio.Group size="small" value={mode} onChange={(e) => setMode(e.target.value as Mode)} options={[{ value: 'and', label: 'Có tất cả' }, { value: 'or', label: 'Có một trong số' }]} />
              </div>
            ),
          },
          {
            key: 'ads', label: 'Nguồn quảng cáo',
            children: (
              <div className="pk-source-body">
                <Input size="small" placeholder="Tìm kiếm" allowClear value={search} onChange={(e) => setSearch(e.target.value)} />
                <div className="pk-source-list">
                  {adList.length === 0 ? empty : (
                    <Checkbox.Group value={pickedAds} onChange={(v) => setPickedAds(v as string[])} className="pk-vertical">
                      {adList.map((a) => (
                        <Checkbox key={a.id} value={a.id}><span className="pk-clip" title={a.id}>{a.title ?? a.id}</span> <span className="pk-dim">({a.n})</span></Checkbox>
                      ))}
                    </Checkbox.Group>
                  )}
                </div>
                <Radio.Group size="small" value={mode} onChange={(e) => setMode(e.target.value as Mode)} options={[{ value: 'and', label: 'Có tất cả' }, { value: 'or', label: 'Có một trong số' }]} />
              </div>
            ),
          },
          { key: 'website', label: 'Nguồn website', children: empty },
        ]}
      />
      <div className="pk-pop-foot">
        <Button size="small" onClick={() => { onApply({ source: null, sourceIds: [] }); onClose(); }}>Bỏ qua</Button>
        <Button size="small" type="primary" onClick={() => { onApply({ source: tab, sourceIds: tab === 'post' ? picked : tab === 'ads' ? pickedAds : [], sourceMode: mode }); onClose(); }}>Lọc</Button>
      </div>
    </div>
  );
}

function StaffFilter({ f, pageQuery, onApply, onClose }: { f: Filters; pageQuery: string; onApply: (next: Partial<Filters>) => void; onClose: () => void }) {
  const [staff, setStaff] = useState<number[]>(f.staff);
  const [none, setNone] = useState(f.staffNone);
  const [me, setMe] = useState(f.staffMe);
  const [bot, setBot] = useState(f.staffBot);
  const [mode, setMode] = useState<Mode>(f.staffMode);
  const [search, setSearch] = useState('');
  const { data } = useApi<{ staff: StaffItem[] }>(`/pk/conversation/staff${pageQuery}`);
  const list = (data?.staff ?? []).filter((s) => s.display_name.toLowerCase().includes(search.trim().toLowerCase()));
  const toggle = (id: number): void => setStaff((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  return (
    <div className="pk-pop pk-staff-pop">
      <Tabs
        size="small" defaultActiveKey="staff"
        items={[
          {
            key: 'staff', label: 'Lọc nhân viên',
            children: (
              <div className="pk-source-body">
                <Input size="small" placeholder="Tìm kiếm nhân viên" allowClear value={search} onChange={(e) => setSearch(e.target.value)} />
                <div className="pk-source-list">
                  <Checkbox checked={none} onChange={(e) => setNone(e.target.checked)}>Chưa phân công</Checkbox>
                  <Checkbox checked={me} onChange={(e) => setMe(e.target.checked)}>Của tôi</Checkbox>
                  <Checkbox checked={bot} onChange={(e) => setBot(e.target.checked)}>Bot đang trả lời</Checkbox>
                  {list.map((s) => <Checkbox key={s.id} checked={staff.includes(s.id)} onChange={() => toggle(s.id)}><UserAvatar userId={s.id} name={s.display_name} size={18} badge={8} style={{ marginRight: 6 }} />{s.display_name}</Checkbox>)}
                </div>
                <Radio.Group size="small" value={mode} onChange={(e) => setMode(e.target.value as Mode)} options={[{ value: 'and', label: 'Nhân viên A và B' }, { value: 'or', label: 'Nhân viên A hoặc B' }]} />
              </div>
            ),
          },
          { key: 'group', label: 'Lọc phân công theo nhóm', disabled: true },
        ]}
      />
      <div className="pk-pop-foot">
        <Button size="small" onClick={() => { onApply({ staff: [], staffNone: false, staffMe: false, staffBot: false }); onClose(); }}>Bỏ qua</Button>
        <Button size="small" type="primary" onClick={() => { onApply({ staff, staffNone: none, staffMe: me, staffBot: bot, staffMode: mode }); onClose(); }}>Áp dụng</Button>
      </div>
    </div>
  );
}

export function FilterRail({ filters: f, onChange, total, pageQuery, muted, onToggleMute, notifyOn, onToggleNotify }: Props) {
  const [open, setOpen] = useState<'time' | 'source' | 'staff' | null>(null);
  const set = (patch: Partial<Filters>): void => onChange({ ...f, ...patch });
  const toggleOpen = (k: 'time' | 'source' | 'staff') => (v: boolean): void => setOpen(v ? k : open === k ? null : open);
  const close = (): void => setOpen(null);
  const searching = f.q.trim() !== '';
  // Chuyển sang xem tin nhắn thì bỏ lọc theo bài viết (bài viết chỉ có bình luận), không để danh sách rỗng khó hiểu
  const noPost: Partial<Filters> = f.source === 'post' ? { source: null, sourceIds: [] } : {};

  const allMenu = (
    <div className="pk-dark-menu">
      <div className="pk-dark-title">Tất cả hội thoại (đang hiển thị: {total ?? '…'})</div>
      <Radio.Group value={f.done} onChange={(e) => set({ done: e.target.value as Filters['done'] })} className="pk-dark-list">
        <Radio value="open">Cần xử lý</Radio>
        <Radio value="done">Đã xử lý xong</Radio>
        <Radio value="all">Tất cả</Radio>
      </Radio.Group>
      <div className="pk-dark-sep" />
      <Checkbox checked={f.star} onChange={(e) => set({ star: e.target.checked })}>Có gắn sao</Checkbox>
    </div>
  );
  const commentMenu = (
    <div className="pk-dark-menu">
      <div className="pk-dark-title">Lọc bình luận</div>
      <Radio.Group value={f.kind === 'comment' ? (f.comment ?? 'all') : null} onChange={(e) => set({ kind: 'comment', comment: e.target.value as CommentFilter })} className="pk-dark-list">
        {COMMENT_ITEMS.map((i) => <Radio key={i.v} value={i.v}>{i.t}</Radio>)}
      </Radio.Group>
    </div>
  );
  // Ba lựa chọn AI của Pancake thuộc phần bot, để trống trên hệ thống này
  const messageMenu = (
    <div className="pk-dark-menu">
      <div className="pk-dark-title">Lọc tin nhắn</div>
      <Radio.Group
        value={f.kind === 'message' ? (f.unanswered ? 'unanswered' : 'all') : null} className="pk-dark-list"
        onChange={(e) => set({ kind: 'message', comment: null, unanswered: e.target.value === 'unanswered' ? (f.unanswered ?? 'newest') : null, ...noPost })}
      >
        <Radio value="all">Tất cả</Radio>
        <Radio value="unanswered">Tin chưa trả lời</Radio>
        {MESSAGE_AI_ITEMS.map((t) => <Radio key={t} value={t} disabled title="Chưa hỗ trợ">{t}</Radio>)}
      </Radio.Group>
    </div>
  );
  const unansweredMenu = (
    <div className="pk-dark-menu">
      <div className="pk-dark-title">Lọc chưa trả lời</div>
      <Radio.Group value={f.unanswered} onChange={(e) => set({ unanswered: e.target.value as UnansweredFilter })} className="pk-dark-list">
        {UNANSWERED_ITEMS.map((i) => <Radio key={i.v} value={i.v}>{i.t}</Radio>)}
      </Radio.Group>
    </div>
  );

  return (
    <nav className="pk-rail" aria-label="Bộ lọc hội thoại">
      <HoverMenu icon={<ChatsCircle size={ICON} weight={W} />} on={!searching && f.done === 'open' && !f.star} tip="Tất cả hội thoại" content={allMenu}
        onClick={() => onChange({ ...f, q: '', unread: false, kind: null, comment: null, rated: false, phone: null, star: false, unanswered: null, from: null, to: null, source: null, sourceIds: [], staff: [], staffNone: false, staffMe: false, staffBot: false, done: 'open', tagIn: [], tagOut: [], noTag: false, sysIn: [], sysOut: [] })} />
      <RailButton icon={<EyeSlash size={ICON} weight={W} />} on={f.unread} tip="Lọc chưa đọc" onClick={() => set({ unread: !f.unread })} />
      <HoverMenu icon={<ChatCircleText size={ICON} weight={W} />} on={f.kind === 'comment'} tip="Lọc bình luận" content={commentMenu}
        onClick={() => set(f.kind === 'comment' ? { kind: null, comment: null } : { kind: 'comment', comment: 'all' })} />
      <HoverMenu icon={<EnvelopeSimple size={ICON} weight={W} />} on={f.kind === 'message'} tip="Lọc tin nhắn" content={messageMenu}
        onClick={() => set(f.kind === 'message' ? { kind: null, comment: null } : { kind: 'message', comment: null, ...noPost })} />
      {/* Ngôi sao lọc hội thoại mình đã gắn sao (trước là nút "Lọc đánh giá" chưa có dữ liệu, bấm không ra gì) */}
      <RailButton icon={<Star size={ICON} weight={f.star ? 'fill' : W} />} on={f.star} tip="Lọc hội thoại có gắn sao" onClick={() => set({ star: !f.star })} />
      <RailButton icon={<Phone size={ICON} weight={W} />} on={f.phone === 'has'} tip="Lọc có số điện thoại" onClick={() => set({ phone: f.phone === 'has' ? null : 'has' })} />
      <RailButton icon={<PhoneSlash size={ICON} weight={W} />} on={f.phone === 'none'} tip="Lọc không có số điện thoại" onClick={() => set({ phone: f.phone === 'none' ? null : 'none' })} />
      <HoverMenu icon={<ClockCountdown size={ICON} weight={W} />} on={f.unanswered !== null} tip="Lọc chưa trả lời" content={unansweredMenu}
        onClick={() => set({ unanswered: f.unanswered ? null : 'newest' })} />
      <Popover open={open === 'time'} onOpenChange={toggleOpen('time')} trigger="click" placement="rightTop" arrow={false} content={<TimeFilter key={`${f.from}${f.to}${open}`} f={f} onApply={set} onClose={close} />}>
        <span><RailButton icon={<CalendarBlank size={ICON} weight={W} />} on={f.from !== null || f.to !== null} tip="Lọc theo khoảng thời gian" /></span>
      </Popover>
      <Popover open={open === 'source'} onOpenChange={toggleOpen('source')} trigger="click" placement="rightTop" arrow={false} content={<SourceFilter key={`${f.source}${open}`} f={f} pageQuery={pageQuery} onApply={set} onClose={close} />}>
        <span><RailButton icon={<Article size={ICON} weight={W} />} on={f.source !== null} tip="Lọc theo nguồn" /></span>
      </Popover>
      <Popover open={open === 'staff'} onOpenChange={toggleOpen('staff')} trigger="click" placement="rightTop" arrow={false} content={<StaffFilter key={`${f.staff.join()}${open}`} f={f} pageQuery={pageQuery} onApply={set} onClose={close} />}>
        <span><RailButton icon={<UsersThree size={ICON} weight={W} />} on={f.staff.length > 0 || f.staffNone || f.staffMe || f.staffBot} tip="Lọc nhân viên/nhóm được phân công" /></span>
      </Popover>
      <div className="pk-rail-spacer" />
      <RailButton icon={muted ? <SpeakerSlash size={ICON} weight={W} /> : <SpeakerHigh size={ICON} weight={W} />} tip={muted ? 'Bật âm báo tin mới' : 'Tắt âm báo tin mới'} onClick={onToggleMute} />
      <RailButton icon={notifyOn ? <BellRinging size={ICON} weight={W} /> : <BellSlash size={ICON} weight={W} />} tip={notifyOn ? 'Tắt thông báo máy tính' : 'Bật thông báo máy tính'} onClick={onToggleNotify} />
    </nav>
  );
}
