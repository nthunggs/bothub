// Phân quyền: bảng vai trò × 12 ô quyền (chỉ đọc), mở dòng xem người trong vai; Quản trị đổi vai và phạm vi gian từng người ngay trong bot.
import { App as AntApp, Alert, Button, Card, Checkbox, Input, Modal, Popconfirm, Radio, Table, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowsClockwise, CaretDown, CaretRight, Check, CheckCircle, LockSimple, MagnifyingGlass, Minus, PencilSimple, Question } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { UserAvatar } from '../user-avatar';
import { api, errMsg, useApi } from '../../api';
import { ShopTag, suggestCode } from '../../pages/inbox/platform';
import type { PageItem, PagesResponse } from '../../types';
import { pageApi, useSettings } from './settings-context';
import type { AccessUser, Grant, PermissionData } from './types';

type AccessRole = 'admin' | 'manager' | 'lead' | 'agent';

const ROLE_CHOICES: { value: AccessRole | 'none'; label: string }[] = [
  { value: 'admin', label: 'Quản trị' },
  { value: 'manager', label: 'Quản lý' },
  { value: 'lead', label: 'Trưởng nhóm CS' },
  { value: 'agent', label: 'Chăm sóc khách' },
  { value: 'none', label: 'Mất quyền' },
];

/** Ô quyền tròn 16 kiểu Pancake: có quyền nền #8496b4 + dấu tích trắng; không có: trắng viền #d9d9d9. */
function GrantCell({ g, note }: { g: Grant; note?: string }) {
  if (g === 'yes') return <span className="pk-set-grant on" role="img" aria-label="Có quyền"><Check size={11} weight="bold" /></span>;
  if (g === 'part') return <Tooltip title={note}><span className="pk-set-grant on" role="img" aria-label="Có một phần"><Minus size={11} weight="bold" /></span></Tooltip>;
  if (g === 'soon') return <Tooltip title="Chưa hỗ trợ"><span className="pk-set-grant soon" role="img" aria-label="Chưa hỗ trợ" /></Tooltip>;
  return <span className="pk-set-grant" role="img" aria-label="Không có quyền" />;
}

/** Đổi vai trò và gian áp dụng của một người. `only="pages"`: chỉ phân lại gian, giữ nguyên vai (dùng cho Trưởng nhóm CS, Chăm sóc khách). */
export function EditAccessModal({ user, onClose, onSaved, only }: { user: AccessUser; onClose: () => void; onSaved: () => void; only?: 'pages' }) {
  const { message } = AntApp.useApp();
  const pages = useApi<PagesResponse>('/pages');
  // Phạm vi lưu theo ký hiệu gian. Gian chưa có ký hiệu vẫn chọn được: lúc lưu mới đặt ký hiệu gợi ý (đúng tem đang hiện) cho gian đó.
  const list = (pages.data?.groups ?? []).flatMap((g) => g.pages);
  const pick = (p: PageItem): string => p.code ?? `#${p.id}`;
  const [role, setRole] = useState<AccessRole | 'none'>(user.role ?? 'none');
  const [all, setAll] = useState(user.scopes.some((s) => s.all) || user.role === 'admin' || user.role === 'manager');
  const [codes, setCodes] = useState<string[]>([...new Set(user.scopes.flatMap((s) => s.codes))]);
  const [saving, setSaving] = useState(false);
  const global = role === 'admin' || role === 'manager';
  const needPages = (role === 'lead' || role === 'agent') && !all && codes.length === 0;
  /** Đổi các lựa chọn thành ký hiệu gian; gian chưa có ký hiệu thì đặt ký hiệu gợi ý, trùng thì thêm số ở cuối. */
  const resolveCodes = async (): Promise<string[]> => {
    const taken = new Set(list.map((p) => p.code).filter((c): c is string => !!c));
    const out: string[] = [];
    for (const v of codes) {
      if (!v.startsWith('#')) {
        out.push(v);
        continue;
      }
      const page = list.find((p) => pick(p) === v);
      if (!page) continue;
      const base = suggestCode(page.platform, page.name);
      let code = base;
      for (let i = 2; taken.has(code); i++) code = `${base}${i}`;
      await api(`/pages/${page.id}`, { method: 'PATCH', body: { code } });
      taken.add(code);
      out.push(code);
    }
    return out;
  };
  const submit = async (): Promise<void> => {
    setSaving(true);
    try {
      const scoped = role !== 'none' && !global && !all;
      await api(`/users/${user.id}/access`, { method: 'PUT', body: { role: role === 'none' ? null : role, all_pages: role === 'none' ? false : global || all, page_codes: scoped ? await resolveCodes() : [] } });
      message.success(only === 'pages' ? 'Đã phân lại gian. Người này cần đăng nhập lại để có hiệu lực.' : 'Đã đổi quyền. Người này cần đăng nhập lại để có hiệu lực.');
      onSaved();
      onClose();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open title={`${only === 'pages' ? 'Phân gian' : 'Đổi vai trò'}: ${user.display_name}`} okText="Lưu" cancelText="Đóng" onCancel={onClose} onOk={() => void submit()} confirmLoading={saving} okButtonProps={{ disabled: needPages }} width={640}>
      {only !== 'pages' && (
        <Radio.Group value={role} onChange={(e) => setRole(e.target.value)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {ROLE_CHOICES.map((r) => (
            <Radio key={r.value} value={r.value}>{r.label}</Radio>
          ))}
        </Radio.Group>
      )}
      {(role === 'lead' || role === 'agent') && (
        <div style={{ marginTop: only === 'pages' ? 0 : 16 }}>
          <div className="pk-set-subhead">Gian áp dụng{!all && list.length > 0 && <span className="pk-set-row-desc"> · đã chọn {codes.length}/{list.length}</span>}</div>
          <Radio.Group value={all} onChange={(e) => setAll(e.target.value)}>
            <Radio value>Tất cả gian</Radio>
            <Radio value={false}>Chọn gian</Radio>
          </Radio.Group>
          {!all && (
            <div className="pk-access-pages">
              <Checkbox.Group value={codes} onChange={(v) => setCodes(v as string[])}>
                {list.map((p) => (
                  <Checkbox key={p.id} value={pick(p)}>
                    <span className="pk-access-page" title={p.name}><ShopTag platform={p.platform} name={p.name} code={p.code} /><span className="pk-clip">{p.name}</span></span>
                  </Checkbox>
                ))}
              </Checkbox.Group>
              {needPages && <div style={{ color: '#ff4d4f', marginTop: 6 }}>Chọn ít nhất một gian.</div>}
            </div>
          )}
        </div>
      )}
      {global && <div className="pk-set-row-desc" style={{ marginTop: 12 }}>Vai này áp dụng cho mọi gian.</div>}
      <Alert type="info" showIcon style={{ marginTop: 16 }} message="Quyền mới có hiệu lực khi người này đăng nhập lại." />
    </Modal>
  );
}

export function PermissionsSection() {
  const { message } = AntApp.useApp();
  const { pageId, bundle } = useSettings();
  const isAdmin = bundle.role === 'admin';
  const res = useApi<PermissionData>(pageApi(pageId, '/permissions'));
  const access = useApi<{ users: AccessUser[] }>(isAdmin ? '/users/access' : null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string[]>([]);
  const [edit, setEdit] = useState<AccessUser | null>(null);
  const accessOf = useMemo(() => new Map((access.data?.users ?? []).map((u) => [u.id, u])), [access.data]);
  const needle = q.trim().toLowerCase();
  const reloadAll = (): void => {
    res.reload();
    access.reload();
  };

  const remove = async (u: AccessUser): Promise<void> => {
    try {
      await api(`/users/${u.id}/access`, { method: 'PUT', body: { role: null, all_pages: false, page_codes: [] } });
      message.success('Đã chuyển về Mất quyền');
      reloadAll();
    } catch (e) {
      message.error(errMsg(e));
    }
  };

  const data = res.data;
  const groups = useMemo(() => {
    if (!data) return [] as ColumnsType<PermissionData['rows'][number]>;
    const names = [...new Set(data.columns.map((c) => c.group))];
    return names.map((g) => ({
      title: g,
      children: data.columns.filter((c) => c.group === g).map((c) => ({
        title: c.label,
        key: c.key,
        width: 61,
        className: 'cell',
        render: (_: unknown, r: PermissionData['rows'][number]) => <GrantCell g={r.grants[c.key]!} note={c.partNote} />,
      })),
    })) as ColumnsType<PermissionData['rows'][number]>;
  }, [data]);

  if (!data) return <Alert type={res.error ? 'error' : 'info'} message={res.error ?? 'Đang tải…'} />;
  const columns: ColumnsType<PermissionData['rows'][number]> = [
    {
      title: 'Vai trò người dùng',
      key: 'role',
      width: 253,
      fixed: 'left',
      render: (_: unknown, r) => (
        <div className="pk-set-role">
          <button
            type="button"
            className={`pk-set-expand${open.includes(r.role) ? ' on' : ''}`}
            disabled={!r.people.length}
            aria-expanded={open.includes(r.role)}
            aria-label={`Danh sách người trong vai ${r.label}`}
            onClick={() => setOpen(open.includes(r.role) ? open.filter((k) => k !== r.role) : [...open, r.role])}
          >
            {open.includes(r.role) ? <CaretDown size={18} /> : <CaretRight size={18} />}
          </button>
          <div>
          <span className="pk-set-role-name">{r.label}</span>
          {r.locked && <LockSimple size={18} weight="fill" style={{ marginLeft: 6, verticalAlign: -3, color: '#389e0d' }} />}
          {r.role === 'none' && <Tooltip title="Tài khoản mới đăng nhập bằng Lark nằm ở đây cho tới khi Quản trị phân quyền"><Question size={13} style={{ marginLeft: 6, verticalAlign: -2, color: '#98a2b3' }} /></Tooltip>}
          <div className="pk-set-row-desc">{r.people.length ? `${r.people.length} người` : ''}</div>
          </div>
        </div>
      ),
    },
    ...groups,
  ];
  return (
    <>
      <div className="pk-set-head">
        <h2 className="pk-set-title">Phân quyền</h2>
      </div>
      <Card className="pk-set-card" variant="borderless">
        <div className="pk-set-toolbar">
          <Input className="pk-set-perm-search" allowClear prefix={<MagnifyingGlass size={16} />} placeholder="Tìm kiếm tài khoản" style={{ width: 250 }} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="sp" />
          <Button className="pk-set-outline" icon={<ArrowsClockwise size={20} />} onClick={() => { reloadAll(); message.success('Đã tải lại quyền'); }}>Đồng bộ quyền</Button>
        </div>
        <div className="pk-set-legend">
          <span><span className="pk-set-legend-sq"><Check size={11} weight="bold" /></span> Chọn quyền cá nhân</span>
          <span><CheckCircle size={20} color="#389e0d" weight="fill" /> Quyền theo vai trò mặc định</span>
          <span><span className="pk-set-grant on"><Minus size={11} weight="bold" /></span> Một phần: rê chuột vào ô để xem</span>
        </div>
        <Table<PermissionData['rows'][number]>
          className="pk-set-perm"
          size="small"
          rowKey="role"
          rowClassName={(r) => (open.includes(r.role) ? 'open' : '')}
          bordered
          pagination={false}
          columns={columns}
          dataSource={data.rows}
          scroll={{ x: 'max-content' }}
          expandable={{
            showExpandColumn: false,
            // Đang tìm thì mở sẵn các vai có người khớp
            expandedRowKeys: needle ? data.rows.filter((r) => r.people.some((p) => p.display_name.toLowerCase().includes(needle))).map((r) => r.role) : open,
            rowExpandable: (r) => r.people.length > 0,
            expandedRowRender: (r) => {
              const people = r.people.filter((p) => !needle || p.display_name.toLowerCase().includes(needle));
              return (
                <div>
                  {people.length === 0 && <span className="pk-set-row-desc">Không có tài khoản nào khớp.</span>}
                  {people.map((p) => {
                    const a = accessOf.get(p.id);
                    return (
                      <div key={p.id} className="pk-set-person">
                        <span><UserAvatar userId={p.id} name={p.display_name} size={20} style={{ marginRight: 8 }} />{p.display_name}{a?.lark_email && <span className="pk-set-row-desc"> · {a.lark_email}</span>}</span>
                        {isAdmin && a && (
                          <span style={{ whiteSpace: 'nowrap' }}>
                            <Tooltip title={a.editable ? 'Đổi vai trò' : 'Quyền do Hub cấp, sửa ở Hub'}>
                              <Button size="small" type="text" disabled={!a.editable} aria-label={`Đổi vai trò ${p.display_name}`} icon={<PencilSimple size={14} />} onClick={() => setEdit(a)} />
                            </Tooltip>
                            {a.editable && a.role && (
                              <Popconfirm title={`Xoá quyền của ${p.display_name}?`} description="Chuyển về Mất quyền." okText="Xoá người này" cancelText="Không" onConfirm={() => void remove(a)}>
                                <Button size="small" type="link" danger>Xoá người này</Button>
                              </Popconfirm>
                            )}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            },
          }}
        />
      </Card>
      <div className="pk-set-row-desc">
        {isAdmin ? 'Nhân viên tự đăng nhập bằng Lark; lần đầu vào nằm ở hàng Mất quyền cho tới khi Quản trị phân quyền ở đây.' : 'Chỉ Quản trị đổi được vai trò và phạm vi gian.'}{' '}
        {data.hub_url && <>Người vào từ <a href={data.hub_url} target="_blank" rel="noreferrer">Hub</a> có quyền do Hub cấp.</>}
      </div>
      {edit && <EditAccessModal user={edit} onClose={() => setEdit(null)} onSaved={reloadAll} />}
    </>
  );
}
