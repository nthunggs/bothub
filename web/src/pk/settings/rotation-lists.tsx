// Danh sách tài khoản của chế độ xoay vòng: nhóm nhân viên, tỉ lệ, cột Tin nhắn / Bình luận, trạng thái nhận, ca làm việc.
import { App as AntApp, Button, Checkbox, Dropdown, Input, InputNumber, Modal, Select, Tabs, Tooltip, Form, Popconfirm } from 'antd';
import { Broom, ClockCounterClockwise, MagnifyingGlass, Plus, SortAscending, Trash } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errMsg } from '../../api';
import { scopePath, usePageScope } from '../page-scope';
import { pageApi, useSettings } from './settings-context';
import { DAY_NAMES, fmtMin } from './work-hours-grid';
import type { Candidate, RotGroup, RotShift, RotStaff, SplitMode, StaffStatus } from './types';

export const STATUS_TEXT: Record<StaffStatus, string> = { available: 'Đang nhận', away: 'Tạm vắng', lock: 'Khoá nhận' };
const STATUS_COLOR: Record<StaffStatus, string> = { available: '#52c41a', away: '#faad14', lock: '#f5222d' };
export const SPLIT_TEXT: Record<SplitMode, string> = { even: 'Chia đều', online_only: 'Chỉ trực tuyến', prefer_online: 'Ưu tiên trực tuyến' };

export function StatusDot({ status, person, onChanged, canLock }: { status: StaffStatus; person: Candidate; onChanged: () => void; canLock: boolean }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const items = (Object.keys(STATUS_TEXT) as StaffStatus[]).filter((s) => s !== 'lock' || canLock).map((s) => ({
    key: s,
    label: <span><span className="pk-set-dot" style={{ background: STATUS_COLOR[s] }} />{STATUS_TEXT[s]}</span>,
    onClick: async () => {
      try {
        await api(pageApi(pageId, '/rotation/status'), { method: 'PUT', body: { user_id: person.id, status: s } });
        message.success('Đã đổi trạng thái nhận');
        onChanged();
      } catch (e) {
        message.error(errMsg(e));
      }
    },
  }));
  return (
    <Dropdown menu={{ items }} trigger={['click']}>
      <Tooltip title={`${STATUS_TEXT[status]} (bấm để đổi)`}>
        <button type="button" className="pk-set-status" aria-label={`Trạng thái nhận của ${person.display_name}`}>
          <span className="pk-set-dot" style={{ background: STATUS_COLOR[status], margin: 0 }} />
        </button>
      </Tooltip>
    </Dropdown>
  );
}

interface ListsProps {
  mode: 'group' | 'custom';
  candidates: Candidate[];
  staff: RotStaff[];
  setStaff: (s: RotStaff[]) => void;
  groups: RotGroup[];
  setGroups: (g: RotGroup[]) => void;
  statuses: Record<string, StaffStatus>;
  reloadStatuses: () => void;
  disabled: boolean;
  canLock: boolean;
}

export function AccountLists(p: ListsProps) {
  return p.mode === 'group' ? <GroupLists {...p} /> : <StaffLists {...p} />;
}

function GroupLists({ candidates, groups, setGroups, disabled }: ListsProps) {
  const [sel, setSel] = useState(0);
  const [q, setQ] = useState('');
  const g = groups[sel];
  const people = candidates.filter((c) => c.display_name.toLowerCase().includes(q.trim().toLowerCase()));
  const patch = (i: number, v: Partial<RotGroup>): void => setGroups(groups.map((x, j) => (j === i ? { ...x, ...v } : x)));
  return (
    <Tabs
      size="small"
      tabBarExtraContent={<Button size="small" icon={<Plus size={13} />} disabled={disabled || groups.length >= 50} onClick={() => { setGroups([...groups, { name: `Nhóm #${groups.length + 1}`, weight: 1, user_ids: [] }]); setSel(groups.length); }}>Thêm nhóm</Button>}
      items={[
        {
          key: 'members',
          label: 'Nhóm nhân viên',
          children: (
            <div className="pk-set-cols">
              <div className="pk-set-col">
                {groups.length === 0 && <div className="pk-set-row-desc" style={{ padding: 8 }}>Chưa có nhóm nào. Bấm "Thêm nhóm".</div>}
                {groups.map((x, i) => (
                  <div key={x.id ?? `n${i}`} className="pk-set-person" style={{ background: i === sel ? '#e6f4ff' : undefined, cursor: 'pointer' }} onClick={() => setSel(i)}>
                    <Input size="small" variant="borderless" value={x.name} maxLength={40} disabled={disabled} onChange={(e) => patch(i, { name: e.target.value })} aria-label={`Tên nhóm ${i + 1}`} />
                    <span className="pk-set-row-desc">{x.user_ids.length} người</span>
                    <Popconfirm title="Xoá nhóm này?" okText="Xoá" cancelText="Không" disabled={disabled} onConfirm={() => { setGroups(groups.filter((_, j) => j !== i)); setSel(0); }}>
                      <Button size="small" type="text" aria-label="Xoá nhóm" disabled={disabled} icon={<Trash size={14} />} onClick={(e) => e.stopPropagation()} />
                    </Popconfirm>
                  </div>
                ))}
              </div>
              <div className="pk-set-col">
                <Input size="small" allowClear prefix={<MagnifyingGlass size={13} />} placeholder="Tìm nhân viên" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 6 }} />
                {g ? people.map((c) => (
                  <div key={c.id} className="pk-set-person">
                    <Checkbox disabled={disabled} checked={g.user_ids.includes(c.id)} onChange={(e) => patch(sel, { user_ids: e.target.checked ? [...g.user_ids, c.id] : g.user_ids.filter((x) => x !== c.id) })}>{c.display_name}</Checkbox>
                  </div>
                )) : <div className="pk-set-row-desc">Chọn một nhóm bên trái.</div>}
              </div>
            </div>
          ),
        },
        {
          key: 'ratio',
          label: 'Tỷ lệ nhóm',
          children: (
            <div className="pk-set-col" style={{ maxHeight: 'none' }}>
              {groups.map((x, i) => (
                <div key={x.id ?? `n${i}`} className="pk-set-person">
                  <span>{x.name}</span>
                  <InputNumber size="small" min={1} max={100} disabled={disabled} value={x.weight} onChange={(v) => patch(i, { weight: v ?? 1 })} addonAfter="lượt" />
                </div>
              ))}
              {groups.length === 0 && <div className="pk-set-row-desc">Chưa có nhóm nào.</div>}
            </div>
          ),
        },
      ]}
    />
  );
}

function StaffLists({ candidates, staff, setStaff, statuses, reloadStatuses, disabled, canLock }: ListsProps) {
  const scope = usePageScope();
  const [q, setQ] = useState('');
  const byId = useMemo(() => new Map(staff.map((s) => [s.user_id, s])), [staff]);
  const shown = candidates.filter((c) => c.display_name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: number, field: 'for_messages' | 'for_comments', on: boolean): void => {
    const cur = byId.get(id);
    if (!cur) return setStaff([...staff, { user_id: id, weight: 1, for_messages: field === 'for_messages' && on, for_comments: field === 'for_comments' && on }]);
    const next = { ...cur, [field]: on };
    // Không còn nhận tin nhắn lẫn bình luận thì ra khỏi danh sách
    setStaff(next.for_messages || next.for_comments ? staff.map((s) => (s.user_id === id ? next : s)) : staff.filter((s) => s.user_id !== id));
  };
  const count = (f: 'for_messages' | 'for_comments'): number => staff.filter((s) => s[f]).length;
  const column = (title: string, field: 'for_messages' | 'for_comments') => (
    <div className="pk-set-col">
      <div className="pk-set-col-head"><span>{title}</span><span className="pk-set-row-desc">Đã chọn {count(field)}</span></div>
      {shown.map((c) => (
        <div key={c.id} className="pk-set-person">
          <Checkbox disabled={disabled} checked={byId.get(c.id)?.[field] ?? false} onChange={(e) => toggle(c.id, field, e.target.checked)}>{c.display_name}</Checkbox>
          <StatusDot person={c} status={statuses[c.id] ?? 'available'} onChanged={reloadStatuses} canLock={canLock} />
        </div>
      ))}
      {shown.length === 0 && <div className="pk-set-row-desc" style={{ padding: 8 }}>Không có tài khoản nào.</div>}
    </div>
  );
  return (
    <Tabs
      size="small"
      tabBarExtraContent={
        <div style={{ display: 'flex', gap: 6 }}>
          <Input size="small" allowClear prefix={<MagnifyingGlass size={13} />} placeholder="Tìm nhân viên" style={{ width: 150 }} value={q} onChange={(e) => setQ(e.target.value)} />
          <Tooltip title="Sắp xếp danh sách theo tên"><Button size="small" disabled={disabled} icon={<SortAscending size={14} />} onClick={() => setStaff([...staff].sort((a, b) => (candidates.find((c) => c.id === a.user_id)?.display_name ?? '').localeCompare(candidates.find((c) => c.id === b.user_id)?.display_name ?? '', 'vi')))} /></Tooltip>
          <Tooltip title="Lịch sử thay đổi xoay vòng"><Link to={scopePath(scope, 'setting/update_histories')}><Button size="small" icon={<ClockCounterClockwise size={14} />} /></Link></Tooltip>
          <Tooltip title="Xoá hàng đợi: đưa mọi tỉ lệ về 1"><Button size="small" disabled={disabled} icon={<Broom size={14} />} onClick={() => setStaff(staff.map((s) => ({ ...s, weight: 1 })))} /></Tooltip>
        </div>
      }
      items={[
        { key: 'staff', label: 'Nhân viên', children: <div className="pk-set-cols">{column('Tin nhắn', 'for_messages')}{column('Bình luận', 'for_comments')}<HiddenPages /></div> },
        {
          key: 'ratio',
          label: 'Tỷ lệ chia',
          children: (
            <div className="pk-set-col" style={{ maxHeight: 'none' }}>
              {staff.length === 0 && <div className="pk-set-row-desc">Chưa chọn tài khoản nào ở tab Nhân viên.</div>}
              {staff.map((s) => {
                const c = candidates.find((x) => x.id === s.user_id);
                return (
                  <div key={s.user_id} className="pk-set-person">
                    <span>{c?.display_name ?? `#${s.user_id}`}</span>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <InputNumber size="small" min={1} max={100} disabled={disabled} value={s.weight} onChange={(v) => setStaff(staff.map((x) => (x.user_id === s.user_id ? { ...x, weight: v ?? 1 } : x)))} addonAfter="lượt" />
                      <Button size="small" type="text" disabled={disabled} onClick={() => setStaff(staff.map((x) => (x.user_id === s.user_id ? { ...x, weight: 1 } : x)))}>1</Button>
                    </span>
                  </div>
                );
              })}
              {staff.length > 0 && <div className="pk-set-row-desc" style={{ padding: '6px 4px' }}>Một vòng gồm {staff.reduce((a, s) => a + s.weight, 0)} lượt. Đổi tỉ lệ thì hết vòng cũ mới áp dụng.</div>}
            </div>
          ),
        },
      ]}
    />
  );
}

function HiddenPages() {
  return (
    <div className="pk-set-col" style={{ gridColumn: '1 / -1', maxHeight: 'none' }}>
      <div className="pk-set-col-head"><span>Đã ẩn trang</span></div>
      <div className="pk-set-row-desc" style={{ padding: '2px 8px' }}>Tài khoản mất quyền với gian không còn hiện ở danh sách này.</div>
    </div>
  );
}

// ---- Ca làm việc ----

export function ShiftsEditor({ shifts, setShifts, candidates, disabled }: { shifts: RotShift[]; setShifts: (s: RotShift[]) => void; candidates: Candidate[]; disabled: boolean }) {
  const [edit, setEdit] = useState<{ index: number; shift: RotShift } | null>(null);
  const blank: RotShift = { name: `Ca ${shifts.length + 1}`, weekdays: [0, 1, 2, 3, 4, 5, 6], start_min: 8 * 60, end_min: 17 * 60 + 30, split_mode: 'even', members: [] };
  return (
    <div>
      {shifts.length === 0 && <div className="pk-set-row-desc" style={{ padding: '8px 0' }}>Chưa có ca nào. Mỗi ca có người, tỉ lệ, cách chia và trạng thái nhận riêng, lặp theo ngày.</div>}
      {shifts.map((s, i) => (
        <div key={s.id ?? `n${i}`} className="pk-set-person">
          <span>
            <b>{s.name}</b> · {fmtMin(s.start_min)}-{fmtMin(s.end_min)} · {s.weekdays.length === 7 ? 'Cả tuần' : s.weekdays.map((d) => DAY_NAMES[d]!.replace('Thứ ', 'T').replace('Chủ nhật', 'CN')).join(', ')} · {SPLIT_TEXT[s.split_mode]} · {s.members.length} người
          </span>
          <span style={{ whiteSpace: 'nowrap' }}>
            <Button size="small" type="link" onClick={() => setEdit({ index: i, shift: s })}>{disabled ? 'Xem' : 'Sửa'}</Button>
            {!disabled && <Button size="small" type="link" danger onClick={() => setShifts(shifts.filter((_, j) => j !== i))}>Xoá</Button>}
          </span>
        </div>
      ))}
      <Button size="small" icon={<Plus size={13} />} disabled={disabled || shifts.length >= 20} onClick={() => setEdit({ index: -1, shift: blank })} style={{ marginTop: 6 }}>Thêm ca</Button>
      {edit && <ShiftModal initial={edit.shift} candidates={candidates} disabled={disabled} onClose={() => setEdit(null)} onOk={(s) => { setShifts(edit.index < 0 ? [...shifts, s] : shifts.map((x, j) => (j === edit.index ? s : x))); setEdit(null); }} />}
    </div>
  );
}

function ShiftModal({ initial, candidates, disabled, onClose, onOk }: { initial: RotShift; candidates: Candidate[]; disabled: boolean; onClose: () => void; onOk: (s: RotShift) => void }) {
  const [s, setS] = useState<RotShift>(initial);
  const [err, setErr] = useState<string | null>(null);
  const time = (m: number): string => fmtMin(Math.min(m, 1439));
  const parse = (v: string): number | null => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : null);
  const [from, setFrom] = useState(time(s.start_min));
  const [to, setTo] = useState(s.end_min === 1440 ? '23:59' : time(s.end_min));
  const submit = (): void => {
    const a = parse(from);
    const b = parse(to);
    if (a === null || b === null) return setErr('Giờ phải dạng HH:MM');
    const end = b === 1439 ? 1440 : b;
    if (end <= a) return setErr('Giờ kết thúc phải sau giờ bắt đầu');
    if (!s.name.trim()) return setErr('Tên ca đang trống');
    if (!s.weekdays.length) return setErr('Ca phải có ít nhất một ngày');
    onOk({ ...s, name: s.name.trim(), start_min: a, end_min: end });
  };
  return (
    <Modal open destroyOnClose width={560} title={initial.id || initial.members.length ? 'Ca làm việc' : 'Thêm ca'} onCancel={onClose} cancelText="Đóng" okText="Xong" onOk={submit} okButtonProps={{ disabled }}>
      <Form layout="vertical">
        <Form.Item label="Tên ca"><Input value={s.name} maxLength={40} disabled={disabled} onChange={(e) => setS({ ...s, name: e.target.value })} /></Form.Item>
        <Form.Item label="Lặp theo ngày">
          <Checkbox.Group disabled={disabled} value={s.weekdays} options={DAY_NAMES.map((n, i) => ({ value: i, label: n }))} onChange={(v) => setS({ ...s, weekdays: v as number[] })} />
        </Form.Item>
        <div style={{ display: 'flex', gap: 12 }}>
          <Form.Item label="Từ" style={{ flex: 1 }}><Input value={from} disabled={disabled} placeholder="08:00" onChange={(e) => setFrom(e.target.value)} /></Form.Item>
          <Form.Item label="Đến" style={{ flex: 1 }}><Input value={to} disabled={disabled} placeholder="17:30" onChange={(e) => setTo(e.target.value)} /></Form.Item>
          <Form.Item label="Cách chia" style={{ flex: 1.4 }}>
            <Select disabled={disabled} value={s.split_mode} onChange={(v) => setS({ ...s, split_mode: v })} options={(Object.keys(SPLIT_TEXT) as SplitMode[]).map((k) => ({ value: k, label: SPLIT_TEXT[k] }))} />
          </Form.Item>
        </div>
        <Form.Item label="Nhân viên trong ca">
          <Select
            mode="multiple"
            disabled={disabled}
            value={s.members.map((m) => m.user_id)}
            options={candidates.map((c) => ({ value: c.id, label: c.display_name }))}
            optionFilterProp="label"
            onChange={(ids: number[]) => setS({ ...s, members: ids.map((id) => s.members.find((m) => m.user_id === id) ?? { user_id: id, weight: 1, status: 'available' as StaffStatus }) })}
          />
        </Form.Item>
        {s.members.map((m) => (
          <div key={m.user_id} className="pk-set-person">
            <span>{candidates.find((c) => c.id === m.user_id)?.display_name ?? `#${m.user_id}`}</span>
            <span style={{ display: 'flex', gap: 6 }}>
              <InputNumber size="small" min={1} max={100} disabled={disabled} value={m.weight} addonAfter="lượt" onChange={(v) => setS({ ...s, members: s.members.map((x) => (x.user_id === m.user_id ? { ...x, weight: v ?? 1 } : x)) })} />
              <Select size="small" style={{ width: 110 }} disabled={disabled} value={m.status} options={(Object.keys(STATUS_TEXT) as StaffStatus[]).map((k) => ({ value: k, label: STATUS_TEXT[k] }))} onChange={(v) => setS({ ...s, members: s.members.map((x) => (x.user_id === m.user_id ? { ...x, status: v } : x)) })} />
            </span>
          </div>
        ))}
        {err && <div style={{ color: '#ff4d4f', marginTop: 8 }}>{err}</div>}
      </Form>
    </Modal>
  );
}
