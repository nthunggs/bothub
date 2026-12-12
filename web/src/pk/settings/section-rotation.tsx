// Chế độ xoay vòng: 4 thẻ chế độ, cấu hình chi tiết từng chế độ, danh sách tài khoản, chia ca. Đợt này chỉ lưu cấu hình.
import { App as AntApp, Alert, Button, Card, InputNumber, Select, Switch, Tooltip } from 'antd';
import { ArrowsLeftRight, ArrowsSplit, CalendarCheck, Check, Clock, Eye, GearSix, Hourglass, Lightning, Prohibit, PushPin, Shuffle, UserCircle, UserPlus, UsersFour, UserSwitch, HandPointing } from '@phosphor-icons/react';
import { Link } from 'react-router-dom';
import { useEffect, useState, type ReactNode } from 'react';
import { api, errMsg, useApi } from '../../api';
import { scopePath, usePageScope } from '../page-scope';
import { Group } from './option-row';
import { AccountLists, ShiftsEditor, SPLIT_TEXT } from './rotation-lists';
import { pageApi, useSettings } from './settings-context';
import type { StaffStatus, Mode, RotGroup, RotShift, RotStaff, RotationConfig, RotationData, SplitMode } from './types';

const MODES: { key: Mode; name: string; desc: string }[] = [
  { key: 'off', name: 'Tắt chế độ phân công', desc: 'Ai cũng thấy và trả lời tất cả; Quản trị phân công tay nếu cần.' },
  { key: 'self', name: 'Nhân viên tự phân công', desc: 'Nhân viên bấm nút nhận hội thoại.' },
  { key: 'group', name: 'Phân công theo nhóm', desc: 'Cùng nhóm cùng xem và trả lời; chia theo tỷ lệ nhóm.' },
  { key: 'custom', name: 'Tuỳ chọn tài khoản', desc: 'Tự động chia cho từng tài khoản theo tỉ lệ, trạng thái nhận và ca.' },
];

const MODE_ICONS: Record<Mode, ReactNode> = {
  off: <Prohibit size={20} />,
  self: <HandPointing size={20} />,
  group: <UsersFour size={20} />,
  custom: <UserSwitch size={20} />,
};

const Sw = ({ v, on, disabled }: { v: boolean; on: (b: boolean) => void; disabled?: boolean }) => <Switch checked={v} disabled={disabled} onChange={on} />;

/** Biểu tượng cột trái của từng nhóm cấu hình (Pancake vẽ mỗi nhóm một biểu tượng 20). */
const ROT_ICONS: Record<string, ReactNode> = {
  'Quyền xem': <Eye size={20} />,
  'Người trong danh sách': <Eye size={20} />,
  'Tự động phân công': <Lightning size={20} />,
  'Chuyển hội thoại cho nhóm khác': <ArrowsLeftRight size={20} />,
  'Phân công cố định cho 01 nhóm': <PushPin size={20} />,
  'Cách thức chia hội thoại': <ArrowsSplit size={20} />,
  'Xáo trộn danh sách nhân viên': <Shuffle size={20} />,
  'Số lượng tài khoản chính mỗi hội thoại': <UserCircle size={20} />,
  'Phân công thêm': <UserPlus size={20} />,
  'Số lượng hội thoại chờ đọc tối đa mỗi tài khoản': <Hourglass size={20} />,
  'Thời gian phân công hội thoại': <Clock size={20} />,
  'Bật/Tắt chia ca tự động': <CalendarCheck size={20} />,
};

/** Nhóm cấu hình kiểu Pancake: biểu tượng, tên nhóm, dòng mô tả và điều khiển canh phải. */
function Opt({ title, desc, control, note }: { title: string; desc?: ReactNode; control?: ReactNode; note?: ReactNode }) {
  return <Group icon={ROT_ICONS[title] ?? <GearSix size={20} />} title={title} desc={<span>{desc}{note && <span className="pk-set-row-note">{note}</span>}</span>} control={control} />;
}

function Editor({ data, reload }: { data: RotationData; reload: () => void }) {
  const { message } = AntApp.useApp();
  const { pageId } = useSettings();
  const scope = usePageScope();
  const [mode, setMode] = useState<Mode>(data.mode);
  const [cfg, setCfg] = useState<RotationConfig>(data.config);
  const [staff, setStaff] = useState<RotStaff[]>(data.staff);
  const [groups, setGroups] = useState<RotGroup[]>(data.groups);
  const [shifts, setShifts] = useState<RotShift[]>(data.shifts);
  const [saving, setSaving] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, StaffStatus>>(data.statuses);
  // Đổi trạng thái nhận chỉ tải lại trạng thái, không đè phần đang sửa chưa lưu
  const reloadStatuses = (): void => void api<RotationData>(pageApi(pageId, '/rotation')).then((r) => setStatuses(r.statuses)).catch((e: unknown) => message.error(errMsg(e)));
  useEffect(() => {
    setStatuses(data.statuses);
    setMode(data.mode);
    setCfg(data.config);
    setStaff(data.staff);
    setGroups(data.groups);
    setShifts(data.shifts);
  }, [data]);
  const patch = (p: Partial<RotationConfig>): void => setCfg({ ...cfg, ...p });
  const lists = data.can.edit_lists;
  const view = data.can.change_view;

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      await api(pageApi(pageId, '/rotation'), { method: 'PUT', body: { mode, config: cfg, staff, groups, shifts } });
      message.success('Đã lưu cài đặt xoay vòng');
      reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="pk-set-head">
        <h2 className="pk-set-title">Chế độ xoay vòng</h2>
        <Button type="primary" size="large" style={{ height: 42 }} loading={saving} disabled={!lists} onClick={() => void save()}>Lưu cài đặt</Button>
      </div>
      <Alert type="info" showIcon className="pk-set-banner" message="Đợt này chỉ lưu cấu hình xoay vòng. Máy chia hội thoại tự động sẽ làm ở đợt sau, nên hội thoại mới chưa tự chia theo cài đặt này." />
      <Card className="pk-set-card" title="Cài đặt chế độ" variant="borderless">
        <div className="pk-set-modes" role="radiogroup" aria-label="Chế độ phân công">
          {MODES.map((m) => (
            <Tooltip key={m.key} title={m.desc} mouseEnterDelay={0.5}>
            <button type="button" role="radio" aria-checked={mode === m.key} className={`pk-set-mode${mode === m.key ? ' on' : ''}`} disabled={!data.can.change_mode} onClick={() => setMode(m.key)}>
              <span className="pk-set-mode-name">{MODE_ICONS[m.key]} {m.name}</span>
              {mode === m.key && <Check className="tick" size={20} weight="bold" />}
            </button>
            </Tooltip>
          ))}
        </div>
        {!data.can.change_mode && <div className="pk-set-row-note" style={{ paddingBottom: 8 }}>Chế độ xoay vòng là cài đặt hệ thống: chỉ Quản trị đổi chế độ, danh sách người nhận, tỉ lệ và ca.</div>}
      </Card>

      {(mode === 'group' || mode === 'custom') && (
        <Card className="pk-set-card" title="Danh sách tài khoản" variant="borderless">
          <AccountLists mode={mode} candidates={data.candidates} staff={staff} setStaff={setStaff} groups={groups} setGroups={setGroups} statuses={statuses} reloadStatuses={reloadStatuses} disabled={!lists} canLock={lists} />
          {mode === 'custom' && (
            <Opt title="Bật/Tắt chia ca tự động" desc="Mỗi ca có nhân viên, tỉ lệ, cách chia và trạng thái nhận riêng, lặp theo ngày." control={<Sw v={cfg.auto_shift} disabled={!lists} on={(b) => patch({ auto_shift: b })} />} />
          )}
          {mode === 'custom' && cfg.auto_shift && <ShiftsEditor shifts={shifts} setShifts={setShifts} candidates={data.candidates} disabled={!lists} />}
        </Card>
      )}

      <Card className="pk-set-card" title="Cấu hình chi tiết" variant="borderless">
        {mode === 'off' && (
          <Opt title="Quyền xem" desc="Nhân viên chỉ xem được hội thoại được chia cho mình" control={<Sw v={cfg.view_own_only} disabled={!view} on={(b) => patch({ view_own_only: b })} />} />
        )}
        {mode === 'self' && (
          <>
            <Opt title="Quyền xem" desc="Nhân viên chỉ xem được hội thoại được chia cho mình và chưa được chia cho ai" control={<Sw v={cfg.view_include_unassigned} disabled={!view} on={(b) => patch({ view_include_unassigned: b })} />} />
            <Opt title="Tự động phân công" desc="Tự động phân công cho nhân viên nào trả lời tin nhắn đầu tiên" control={<Sw v={cfg.auto_assign_first_replier} disabled={!lists} on={(b) => patch({ auto_assign_first_replier: b })} />} />
          </>
        )}
        {mode === 'group' && (
          <>
            <Opt title="Chuyển hội thoại cho nhóm khác" desc="Cho nhân viên chuyển hội thoại sang nhóm khác trong danh sách" control={<Sw v={cfg.group_transfer} disabled={!lists} on={(b) => patch({ group_transfer: b })} />} />
            <Opt
              title="Phân công cố định cho 01 nhóm"
              desc="Chọn nhóm nhận hội thoại mới"
              control={<Select style={{ width: 180 }} disabled={!lists} value={cfg.fixed_group_index ?? -1} options={[{ value: -1, label: 'Không cố định' }, ...groups.map((g, i) => ({ value: i, label: g.name }))]} onChange={(v) => patch({ fixed_group_index: v < 0 ? null : v })} />}
            />
            <Opt title="Quyền xem" desc="Người không nằm trong danh sách xem được tất cả" control={<Sw v={cfg.view_outside_all} disabled={!view} on={(b) => patch({ view_outside_all: b })} />} />
          </>
        )}
        {mode === 'custom' && (
          <>
            <Opt
              title="Cách thức chia hội thoại"
              desc="Tài khoản trong danh sách vẫn được chia dù đang mất quyền."
              control={<Select style={{ width: 170 }} disabled={!lists} value={cfg.split_mode} options={(Object.keys(SPLIT_TEXT) as SplitMode[]).map((k) => ({ value: k, label: SPLIT_TEXT[k] }))} onChange={(v) => patch({ split_mode: v })} />}
            />
            <Opt title="Xáo trộn danh sách nhân viên" desc="Mỗi vòng bắt đầu ngẫu nhiên" control={<Sw v={cfg.shuffle} disabled={!lists} on={(b) => patch({ shuffle: b })} />} />
            <Opt title="Số lượng tài khoản chính mỗi hội thoại" desc="1: giữ một người cố định, thêm người khác vào hỗ trợ. 0: chuyển hẳn." control={<InputNumber min={0} max={5} disabled={!lists} value={cfg.primary_count} addonAfter="tài khoản" onChange={(v) => patch({ primary_count: v ?? 1 })} />} />
            <Opt
              title="Phân công thêm"
              desc="Phân công thêm tài khoản khác nếu hội thoại chưa được đọc"
              control={
                <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <Select style={{ width: 90 }} disabled={!lists} value={cfg.extra_assign.enabled ? 'on' : 'off'} options={[{ value: 'off', label: 'Tắt' }, { value: 'on', label: 'Bật' }]} onChange={(v) => patch({ extra_assign: { ...cfg.extra_assign, enabled: v === 'on' } })} />
                  {cfg.extra_assign.enabled && (
                    <>
                      <InputNumber min={1} max={1440} disabled={!lists} value={cfg.extra_assign.after_minutes} addonAfter="phút" onChange={(v) => patch({ extra_assign: { ...cfg.extra_assign, after_minutes: v ?? 10 } })} />
                      <InputNumber min={1} max={10} disabled={!lists} value={cfg.extra_assign.retries} addonAfter="lần" onChange={(v) => patch({ extra_assign: { ...cfg.extra_assign, retries: v ?? 1 } })} />
                    </>
                  )}
                </span>
              }
            />
            <Opt
              title="Số lượng hội thoại chờ đọc tối đa mỗi tài khoản"
              desc="Đủ số thì ngừng nhận khách mới; khách cũ vẫn về người cũ."
              control={
                <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  {cfg.max_waiting.enabled && <InputNumber min={1} max={500} disabled={!lists} value={cfg.max_waiting.limit} onChange={(v) => patch({ max_waiting: { ...cfg.max_waiting, limit: v ?? 10 } })} />}
                  <Sw v={cfg.max_waiting.enabled} disabled={!lists} on={(b) => patch({ max_waiting: { ...cfg.max_waiting, enabled: b }, ...(b ? { view_include_unassigned: false } : {}) })} />
                </span>
              }
            />
            <Opt
              title="Thời gian phân công hội thoại"
              desc={<>Giờ làm việc đặt ở <Link to={scopePath(scope, 'setting/general')}>Cài đặt chung</Link>.</>}
              control={<Select style={{ width: 230 }} disabled={!lists} value={cfg.assign_time} options={[{ value: 'full', label: 'Toàn thời gian' }, { value: 'work_hours', label: 'Chỉ phân công trong thời gian làm việc' }]} onChange={(v) => patch({ assign_time: v })} />}
            />
            <Opt title="Quyền xem" desc="Người ngoài danh sách xem được tất cả" control={<Sw v={cfg.view_outside_all} disabled={!view} on={(b) => patch({ view_outside_all: b })} />} />
            <Opt
              title="Người trong danh sách"
              desc="Được chia cho mình và chưa được chia cho ai"
              note={cfg.max_waiting.enabled ? 'Không dùng được khi bật giới hạn chờ đọc.' : undefined}
              control={<Sw v={cfg.view_include_unassigned} disabled={!view || cfg.max_waiting.enabled} on={(b) => patch({ view_include_unassigned: b })} />}
            />
          </>
        )}
      </Card>
    </>
  );
}

export function RotationSection() {
  const { pageId } = useSettings();
  const res = useApi<RotationData>(pageApi(pageId, '/rotation'));
  if (!res.data) return <Card className="pk-set-card" loading={res.loading} variant="borderless">{res.error}</Card>;
  return <Editor data={res.data} reload={res.reload} />;
}
