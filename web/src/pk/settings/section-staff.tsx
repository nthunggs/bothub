// Nhân viên: danh sách tài khoản có tìm, lọc theo vai, cấp hoặc thu quyền; Quản trị mời người mới qua đăng nhập Lark.
// Mỗi người gắn một tài khoản Sapo (chọn từ danh sách Sapo) và tick kho được tạo đơn; cột hiện người đó có quyền tạo đơn trên Sapo hay không.
import { App as AntApp, Alert, Button, Card, Checkbox, Empty, Input, Modal, Popconfirm, Segmented, Select, Skeleton, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowsClockwise, Copy, MagnifyingGlass, PencilSimple, Storefront, UserPlus } from '@phosphor-icons/react';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { ShopTag } from '../../pages/inbox/platform';
import type { PageItem, PagesResponse, User } from '../../types';
import { UserAvatar } from '../user-avatar';
import { EditAccessModal } from './section-permissions';
import { useSettings } from './settings-context';
import type { AccessUser, SapoAccounts, SapoSyncResult, StaffSapo } from './types';

export type StaffFilter = 'all' | 'admin' | 'manager' | 'lead' | 'agent' | 'none';

export const STAFF_ROLE_LABEL: Record<Exclude<StaffFilter, 'all'>, string> = {
  admin: 'Quản trị',
  manager: 'Quản lý',
  lead: 'Trưởng nhóm CS',
  agent: 'Chăm sóc khách',
  none: 'Mất quyền',
};
const ROLE_COLOR: Record<Exclude<StaffFilter, 'all'>, string> = { admin: 'purple', manager: 'blue', lead: 'cyan', agent: 'green', none: 'default' };
const roleOf = (u: AccessUser): Exclude<StaffFilter, 'all'> => u.role ?? 'none';

/** Lọc theo vai và từ khoá (tên, email Lark), người Mất quyền nổi lên đầu, còn lại theo tên. */
export function filterStaff(users: AccessUser[], filter: StaffFilter, q: string): AccessUser[] {
  const needle = q.trim().toLowerCase();
  return users
    .filter((u) => (filter === 'all' || roleOf(u) === filter) && (!needle || u.display_name.toLowerCase().includes(needle) || (u.lark_email ?? '').toLowerCase().includes(needle)))
    .sort((a, b) => Number(!!a.role) - Number(!!b.role) || a.display_name.localeCompare(b.display_name, 'vi'));
}

export function countByRole(users: AccessUser[]): Record<StaffFilter, number> {
  const out: Record<StaffFilter, number> = { all: users.length, admin: 0, manager: 0, lead: 0, agent: 0, none: 0 };
  for (const u of users) out[roleOf(u)] += 1;
  return out;
}

export const fmtLastLogin = (iso: string | null): string => (iso && dayjs(iso).isValid() ? dayjs(iso).format('DD/MM HH:mm') : 'Chưa đăng nhập');

/** Số tem hiện ngay trong ô; phần còn lại gom vào "+N" (rê chuột để xem) cho dòng khỏi cao. */
const MAX_SHOPS_SHOWN = 6;
const MAX_LOCATIONS_SHOWN = 2;

function Scopes({ u, pages }: { u: AccessUser; pages: PageItem[] }) {
  if (!u.role) return <span className="pk-set-row-desc">Chưa có</span>;
  if (u.role === 'admin' || u.role === 'manager' || u.scopes.some((s) => s.all)) return <span>Tất cả gian</span>;
  const codes = [...new Set(u.scopes.flatMap((s) => s.codes))];
  if (!codes.length) return <span className="pk-set-row-desc">Chưa chọn gian</span>;
  const tag = (c: string) => {
    const p = pages.find((x) => x.code === c);
    return p ? <ShopTag key={c} platform={p.platform} name={p.name} code={p.code} /> : <code key={c}>{c}</code>;
  };
  const rest = codes.slice(MAX_SHOPS_SHOWN);
  return (
    <span className="pk-staff-shops">
      {codes.slice(0, MAX_SHOPS_SHOWN).map(tag)}
      {rest.length > 0 && (
        <Tooltip title={<span className="pk-staff-shops">{rest.map(tag)}</span>} color="#fff">
          <span className="pk-staff-more">+{rest.length}</span>
        </Tooltip>
      )}
    </span>
  );
}

function InviteModal({ onClose }: { onClose: () => void }) {
  const { message } = AntApp.useApp();
  const url = `${location.origin}/admin/login`;
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      message.success('Đã chép đường dẫn');
    } catch {
      message.error('Không chép được, hãy chọn và chép tay');
    }
  };
  return (
    <Modal open title="Mời nhân viên" footer={<Button onClick={onClose}>Đóng</Button>} onCancel={onClose} width={520}>
      <ol className="pk-staff-steps">
        <li>Gửi đường dẫn đăng nhập này cho nhân viên.
          <div className="pk-staff-link"><Input readOnly value={url} onFocus={(e) => e.target.select()} /><Button icon={<Copy size={16} />} onClick={() => void copy()}>Chép</Button></div>
        </li>
        <li>Nhân viên bấm "Đăng nhập bằng Lark".</li>
        <li>Quay lại trang này: người mới nằm đầu danh sách với nhãn "Chờ cấp quyền". Bấm "Sửa quyền" để cấp vai và gian.</li>
      </ol>
      <div className="pk-set-row-desc">Hệ thống không tự gửi tin hay thư nào cho nhân viên.</div>
    </Modal>
  );
}

/** Hộp gắn tài khoản Sapo và kho cho một người. Danh sách lấy trực tiếp từ Sapo; máy chủ kiểm lại mã trước khi lưu. */
function EditSapoModal({ user, current, sapo, sapoError, onClose, onSaved }: {
  user: AccessUser; current: StaffSapo | undefined; sapo: SapoAccounts | null; sapoError: string | null; onClose: () => void; onSaved: () => void;
}) {
  const { message } = AntApp.useApp();
  const [account, setAccount] = useState<string | null>(current?.sapo_user_id ?? null);
  const [locations, setLocations] = useState<string[]>(current?.location_ids ?? []);
  const [mainLocation, setMainLocation] = useState<string | null>(current?.default_location_id ?? null);
  const [saving, setSaving] = useState(false);
  // Kho chính chỉ có nghĩa khi tick từ hai kho; bỏ tick kho chính thì kho chính về trống
  const mainValue = locations.length > 1 && mainLocation && locations.includes(mainLocation) ? mainLocation : null;
  const locationName = (id: string): string => sapo?.locations.find((l) => l.id === id)?.name ?? `Kho ${id}`;
  const chosen = sapo?.users.find((u) => u.id === account) ?? null;
  const submit = async (): Promise<void> => {
    setSaving(true);
    try {
      await api(`/users/${user.id}/sapo`, { method: 'PUT', body: { sapo_user_id: account, location_ids: sapo ? locations : [], default_location_id: sapo ? mainValue : null } });
      message.success(`Đã lưu tài khoản Sapo và kho của ${user.display_name}`);
      onSaved();
      onClose();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open title={`Tài khoản Sapo và kho: ${user.display_name}`} okText="Lưu" cancelText="Đóng" onCancel={onClose} onOk={() => void submit()} confirmLoading={saving} okButtonProps={{ disabled: (!sapo && account !== null) || (account === null && locations.length > 0) }} width={520}>
      {sapoError && <Alert type="error" showIcon message={sapoError} description={current?.sapo_user_id ? 'Chưa đọc được danh sách Sapo nên chưa gắn mới được. Vẫn gỡ được tài khoản Sapo hiện có: bấm dấu x ở ô chọn rồi Lưu.' : undefined} style={{ marginBottom: 12 }} />}
      <div className="pk-set-subhead">Tài khoản Sapo</div>
      <Select
        allowClear showSearch style={{ width: '100%' }} placeholder="Chọn tài khoản Sapo của người này" value={account} onChange={(v) => setAccount(v ?? null)} loading={!sapo && !sapoError}
        optionFilterProp="label"
        options={(sapo?.users ?? []).concat(sapo || !current?.sapo_user_id ? [] : [{ id: current.sapo_user_id, name: current.sapo_user_name ?? `Mã ${current.sapo_user_id}`, active: true, can_create_orders: current.sapo_can_create_orders, can_discount: current.sapo_can_discount }]).map((u) => ({ value: u.id, label: `${u.name} · mã ${u.id}${u.active ? '' : ' (đã tắt)'}` }))}
      />
      {account === null && locations.length > 0 && <div className="pk-set-row-desc" style={{ marginTop: 8, color: 'var(--ant-color-error)' }}>Chưa chọn tài khoản Sapo. Chọn tài khoản ở ô trên rồi mới lưu được kho.</div>}
      {chosen && (
        <div style={{ marginTop: 8 }}>
          {chosen.can_create_orders
            ? <Tag color="green" bordered={false}>Có quyền tạo đơn trên Sapo</Tag>
            : <Tag color="orange" bordered={false}>Không có quyền tạo đơn trên Sapo</Tag>}
          {chosen.can_discount ? <Tag color="green" bordered={false}>Có quyền giảm giá</Tag> : <Tag bordered={false}>Không có quyền giảm giá</Tag>}
          {!chosen.can_create_orders && <div className="pk-set-row-desc">{chosen.active ? 'Bật quyền "Tạo đơn hàng" cho tài khoản này trên Sapo thì người này mới tạo được đơn.' : 'Tài khoản Sapo này đã tắt.'}</div>}
        </div>
      )}
      <div className="pk-set-subhead" style={{ marginTop: 16 }}>Kho được tạo đơn</div>
      <Checkbox.Group value={locations} onChange={(v) => setLocations(v as string[])} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {(sapo?.locations ?? []).map((l) => <Checkbox key={l.id} value={l.id}>{l.name}</Checkbox>)}
      </Checkbox.Group>
      {sapo && sapo.locations.length === 0 && <div className="pk-set-row-desc">Sapo chưa có kho nào.</div>}
      {locations.length > 1 && (
        <>
          <div className="pk-set-subhead" style={{ marginTop: 16 }}>Kho chính</div>
          <Select
            allowClear style={{ width: '100%' }} placeholder="Chọn kho người này bán hàng hằng ngày" value={mainValue} onChange={(v) => setMainLocation(v ?? null)}
            options={locations.map((id) => ({ value: id, label: locationName(id) }))}
          />
          <div className="pk-set-row-desc">Dùng để xem tồn, gửi sản phẩm và tạo đơn khi trang không gắn kho của người này. Bỏ trống thì lấy kho đầu danh sách.</div>
        </>
      )}
      <div className="pk-set-row-desc" style={{ marginTop: 12 }}>Người này chỉ tạo được đơn ở các kho đã tick, và phải có tài khoản Sapo với quyền tạo đơn. Quản trị cũng vậy.</div>
    </Modal>
  );
}

export function StaffSection() {
  const { message } = AntApp.useApp();
  const { bundle } = useSettings();
  const isAdmin = bundle.role === 'admin';
  const access = useApi<{ users: AccessUser[] }>(isAdmin ? '/users/access' : null);
  const pages = useApi<PagesResponse>(isAdmin ? '/pages' : null);
  const me = useApi<{ user: User }>(isAdmin ? '/auth/me' : null);
  const [sp] = useSearchParams();
  const { hash } = useLocation();
  // Cài đặt xin đánh giá Google đã chuyển sang Connect › Google Business › tab Cấu hình Feedback: địa chỉ cũ (?tab=danh-gia, #xin-danh-gia) chuyển sang đó
  const movedToConnect = sp.get('tab') === 'danh-gia' || hash === '#xin-danh-gia';
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<StaffFilter>('all');
  const [edit, setEdit] = useState<AccessUser | null>(null);
  /** Người đang được phân lại gian (giữ nguyên vai) */
  const [assign, setAssign] = useState<AccessUser | null>(null);
  const [invite, setInvite] = useState(false);
  const [editSapo, setEditSapo] = useState<AccessUser | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [pick, setPick] = useState<SapoSyncResult | null>(null);
  // Mở màn này máy chủ đồng bộ quyền Sapo của những người đã gắn; đọc danh sách người dùng sau đó để thấy quyền mới nhất
  const sapoLive = useApi<SapoAccounts>(isAdmin ? '/users/sapo-accounts' : null);
  const sapoSettled = !sapoLive.loading;
  const sapoUsers = useApi<{ users: StaffSapo[] }>(isAdmin && sapoSettled ? '/users' : null);
  const sapoOf = useMemo(() => new Map((sapoUsers.data?.users ?? []).map((u) => [u.id, u])), [sapoUsers.data]);
  const locationName = useMemo(() => new Map((sapoLive.data?.locations ?? []).map((l) => [l.id, l.name])), [sapoLive.data]);
  const users = useMemo(() => access.data?.users ?? [], [access.data]);
  const counts = useMemo(() => countByRole(users), [users]);
  const rows = useMemo(() => filterStaff(users, filter, q), [users, filter, q]);
  const pageList = useMemo(() => (pages.data?.groups ?? []).flatMap((g) => g.pages), [pages.data]);

  const head = <div className="pk-set-head"><h2 className="pk-set-title">Nhân viên</h2></div>;
  if (!isAdmin) return <>{head}<Alert type="info" showIcon message="Chỉ Quản trị quản lý nhân viên" /></>;
  if (access.error) return <>{head}<Alert type="error" showIcon message={access.error} action={<Button size="small" onClick={access.reload}>Thử lại</Button>} /></>;
  if (!access.data) return <>{head}<Skeleton active paragraph={{ rows: 6 }} /></>;

  /** Lưu quyền có thể vừa đặt ký hiệu cho gian mới chọn: nạp lại cả danh sách gian để ô "Gian được giao" hiện đúng tem. */
  const reloadAccess = (): void => {
    access.reload();
    pages.reload();
  };

  const revoke = async (u: AccessUser): Promise<void> => {
    try {
      await api(`/users/${u.id}/access`, { method: 'PUT', body: { role: null, all_pages: false, page_codes: [] } });
      message.success(`Đã thu quyền của ${u.display_name}`);
      access.reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  /** Một lượt: đọc tài khoản Sapo, tự gắn người khớp email hoặc tên (khớp duy nhất), làm mới quyền. Kho vẫn do Quản trị tick. */
  const syncSapo = async (): Promise<void> => {
    setSyncing(true);
    try {
      const r = await api<SapoSyncResult>('/users/sapo-sync', { method: 'POST' });
      const parts = [`Đã gắn ${r.linked} người`];
      if (r.ambiguous) parts.push(`${r.ambiguous} người cần chọn tay`);
      if (r.no_match) parts.push(`${r.no_match} người chưa thấy tài khoản Sapo khớp`);
      message.success(`${parts.join(', ')}. Quyền đã làm mới.`);
      if (r.ambiguous) setPick(r);
      sapoLive.reload();
      access.reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSyncing(false);
    }
  };
  const linkOne = async (userId: number, sapoId: string): Promise<void> => {
    try {
      await api(`/users/${userId}/sapo`, { method: 'PUT', body: { sapo_user_id: sapoId, location_ids: [] } });
      message.success('Đã gắn tài khoản Sapo');
      setPick((p) => (p ? { ...p, results: p.results.filter((x) => x.user_id !== userId), ambiguous: p.ambiguous - 1 } : p));
      sapoLive.reload();
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  /** Sửa được quyền người này: không phải chính mình, và quyền không do Hub cấp */
  const canEdit = (u: AccessUser): boolean => u.editable && u.id !== me.data?.user.id;

  const columns: ColumnsType<AccessUser> = [
    {
      title: 'Tên',
      key: 'name',
      width: 200,
      render: (_: unknown, u) => (
        <div className="pk-staff-name">
          <UserAvatar userId={u.id} name={u.display_name} size={28} />
          <div>
            <div className="nm">{u.display_name}{!u.role && <Tag color="orange" bordered={false} style={{ marginLeft: 8 }}>Chờ cấp quyền</Tag>}</div>
            <div className="pk-set-row-desc pk-clip" title={`${u.lark_email ?? ''} · Đăng nhập cuối: ${fmtLastLogin(u.last_login_at)}`}>
              {u.lark_email ? `${u.lark_email} · ` : ''}{fmtLastLogin(u.last_login_at)}
            </div>
          </div>
        </div>
      ),
    },
    {
      title: 'Vai trò',
      key: 'role',
      width: 150,
      render: (_: unknown, u) => (
        <span className="pk-staff-cell">
          <Tag color={ROLE_COLOR[roleOf(u)]} bordered={false}>{STAFF_ROLE_LABEL[roleOf(u)]}</Tag>
          {canEdit(u) && (
            <Tooltip title="Sửa quyền">
              <Button size="small" type="text" icon={<PencilSimple size={14} />} aria-label={`Sửa quyền của ${u.display_name}`} onClick={() => setEdit(u)} />
            </Tooltip>
          )}
        </span>
      ),
    },
    {
      title: 'Gian được giao',
      key: 'scopes',
      render: (_: unknown, u) => {
        // Chỉ vai theo gian (Trưởng nhóm CS, Chăm sóc khách) mới phân gian; Quản trị, Quản lý luôn thấy mọi gian
        const canAssign = (u.role === 'lead' || u.role === 'agent') && canEdit(u);
        return (
          <div className="pk-staff-scope">
            <Scopes u={u} pages={pageList} />
            {canAssign && <Button size="small" type="link" icon={<Storefront size={14} />} onClick={() => setAssign(u)}>Phân gian</Button>}
          </div>
        );
      },
    },
    {
      title: 'Tài khoản Sapo',
      key: 'sapo',
      width: 170,
      render: (_: unknown, u) => {
        const s = sapoOf.get(u.id);
        const editBtn = (
          <Tooltip title="Gắn tài khoản Sapo, phân kho">
            <Button size="small" type="text" icon={<PencilSimple size={14} />} aria-label={`Gắn Sapo cho ${u.display_name}`} onClick={() => setEditSapo(u)} />
          </Tooltip>
        );
        if (!s?.sapo_user_id) return <span className="pk-staff-cell"><span className="pk-set-row-desc">Chưa gắn</span>{editBtn}</span>;
        return (
          <div>
            <span className="pk-staff-cell"><span className="pk-clip" title={s.sapo_user_name ?? undefined}>{s.sapo_user_name ?? `Mã ${s.sapo_user_id}`}</span>{editBtn}</span>
            <div>
              <Tag color={s.sapo_can_create_orders ? 'green' : 'orange'} bordered={false}>Tạo đơn</Tag>
              <Tag color={s.sapo_can_discount ? 'green' : 'default'} bordered={false}>Giảm giá</Tag>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Kho được tạo đơn',
      key: 'locations',
      width: 150,
      render: (_: unknown, u) => {
        const s = sapoOf.get(u.id);
        const ids = s?.location_ids ?? [];
        if (!ids.length) {
          // Có quyền tạo đơn mà chưa có kho: nhắc ngay chỗ này, sửa luôn không cần tìm nút
          return s?.sapo_can_create_orders
            ? <span><Tag color="orange" bordered={false}>Chưa phân kho</Tag><Button size="small" type="link" onClick={() => setEditSapo(u)}>Phân kho</Button></span>
            : <span className="pk-set-row-desc">Chưa phân kho</span>;
        }
        const name = (id: string): string => locationName.get(id) ?? `Kho ${id}`;
        // Kho chính đứng đầu, tô màu
        const main = s?.default_location_id && ids.includes(s.default_location_id) ? s.default_location_id : null;
        const ordered = main ? [main, ...ids.filter((id) => id !== main)] : ids;
        const rest = ordered.slice(MAX_LOCATIONS_SHOWN);
        return (
          <span className="pk-staff-tags">
            {ordered.slice(0, MAX_LOCATIONS_SHOWN).map((id) => <Tag key={id} color={id === main ? 'blue' : undefined} bordered={false} title={id === main ? 'Kho chính' : undefined}>{name(id)}</Tag>)}
            {rest.length > 0 && <Tooltip title={rest.map(name).join(', ')}><span className="pk-staff-more">+{rest.length}</span></Tooltip>}
          </span>
        );
      },
    },
    {
      title: '',
      key: 'act',
      width: 100,
      render: (_: unknown, u) => {
        if (u.id === me.data?.user.id) return <span className="pk-set-row-desc">Tài khoản của bạn</span>;
        if (!u.editable) return <span className="pk-set-row-desc">Quyền do Hub cấp</span>;
        if (!u.role) return <Button size="small" type="link" onClick={() => setEdit(u)}>Cấp quyền</Button>;
        return (
          <Popconfirm title={`Thu quyền của ${u.display_name}?`} description="Chuyển về Mất quyền." okText="Thu quyền" cancelText="Không" onConfirm={() => void revoke(u)}>
            <Button size="small" type="link" danger>Thu quyền</Button>
          </Popconfirm>
        );
      },
    },
  ];

  const staffTab = (
    <>
      <Card className="pk-set-card" variant="borderless">
        <div className="pk-set-toolbar">
          <Input allowClear prefix={<MagnifyingGlass size={16} />} placeholder="Tìm tên hoặc email" style={{ width: 250 }} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="sp" />
          <Tooltip title="Đọc tài khoản Sapo, tự gắn người có email hoặc tên khớp, làm mới quyền tạo đơn và giảm giá">
            <Button icon={<ArrowsClockwise size={18} />} loading={syncing} onClick={() => void syncSapo()}>Đồng bộ Sapo</Button>
          </Tooltip>
          <Button type="primary" icon={<UserPlus size={18} />} onClick={() => setInvite(true)}>Mời nhân viên</Button>
        </div>
        <Segmented<StaffFilter>
          className="pk-staff-filter"
          value={filter}
          onChange={setFilter}
          options={(['all', 'admin', 'manager', 'lead', 'agent', 'none'] as StaffFilter[]).map((k) => ({ value: k, label: `${k === 'all' ? 'Tất cả' : STAFF_ROLE_LABEL[k]} (${counts[k]})` }))}
        />
        <Table<AccessUser>
          size="small"
          rowKey="id"
          columns={columns}
          dataSource={rows}
          pagination={false}
          tableLayout="fixed"
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={users.length ? 'Không có nhân viên khớp' : 'Chưa có nhân viên nào. Bấm "Mời nhân viên" để bắt đầu.'} /> }}
        />
      </Card>
    </>
  );

  if (movedToConnect) return <Navigate to="/connect?kenh=google&tab=feedback" replace />;

  return (
    <>
      {head}
      {staffTab}
      {edit && <EditAccessModal user={edit} onClose={() => setEdit(null)} onSaved={reloadAccess} />}
      {assign && <EditAccessModal only="pages" user={assign} onClose={() => setAssign(null)} onSaved={reloadAccess} />}
      {editSapo && (
        <EditSapoModal user={editSapo} current={sapoOf.get(editSapo.id)} sapo={sapoLive.data} sapoError={sapoLive.error} onClose={() => setEditSapo(null)} onSaved={sapoUsers.reload} />
      )}
      {pick && (
        <Modal open title="Người cần chọn tay" footer={<Button onClick={() => setPick(null)}>Đóng</Button>} onCancel={() => setPick(null)} width={520}>
          <div className="pk-set-row-desc">Có nhiều tài khoản Sapo khớp, hoặc một tài khoản khớp nhiều người. Chọn đúng tài khoản cho từng người (kho tick sau ở "Gắn Sapo").</div>
          {pick.results.filter((x) => x.status === 'ambiguous').map((x) => (
            <div key={x.user_id} style={{ marginTop: 12 }}>
              <strong>{x.display_name}</strong>
              <div>{(x.candidates ?? []).map((c) => (
                <Button key={c.id} size="small" style={{ marginRight: 6, marginTop: 4 }} onClick={() => void linkOne(x.user_id, c.id)}>{c.name} · mã {c.id}</Button>
              ))}</div>
            </div>
          ))}
        </Modal>
      )}
      {invite && <InviteModal onClose={() => setInvite(false)} />}
    </>
  );
}
