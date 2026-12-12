// Khung kiểu Pancake: thanh trên 56px nền chuyển màu, giữa là 5 mục, phải là gian đang mở và chuông. Màn con vẽ trong <Outlet/>.
import { Badge, ConfigProvider, Dropdown } from 'antd';
import viVN from 'antd/locale/vi_VN';
import { SignOut } from '@phosphor-icons/react';
import { useEffect, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../api';
import { atLeast, AuthCtx, canSeeStats, ROLE_LABEL, useUser } from '../auth';
import { canOpenBot } from './bot/bot-nav';
import type { PagesResponse, Role, User } from '../types';
import { NotifyBell } from './notify-bell';
import { MERGE_MIN, mergePath } from './dashboard/dashboard-lib';
import { PagePicker } from './page-picker';
import { lastScope, rememberScope, scopePath, usePageScope } from './page-scope';
import { UserAvatar } from './user-avatar';
import { PK, pkTheme } from './theme';
import './pk.css';

function TopNav({ unread }: { unread: number }) {
  // Khu Bot và Kết nối không gắn với gian nào: dùng gian mở gần nhất, chưa có thì về Bảng điều khiển để chọn gian
  const here = usePageScope();
  const scope = here.ids.length ? here : lastScope();
  const link = (sub?: string): string => (scope ? scopePath(scope, sub) : '/dashboard');
  const user = useUser();
  const items: { id: string; to: string; label: ReactNode; end?: boolean }[] = [
    { id: 'chat', to: link(), label: <Badge count={unread} size="small"><span className="pk-nav-text">Hội thoại</span></Badge>, end: true },
    { id: 'post', to: link('post'), label: 'Bài viết' },
    // Thống kê chỉ Quản lý trở lên
    ...(canSeeStats(user) ? [{ id: 'statistic', to: link('statistic/overview'), label: 'Thống kê' }] : []),
    { id: 'setting', to: link('setting/general'), label: 'Cài đặt' },
  ];
  const { pathname } = useLocation();
  return (
    <nav className="pk-nav" aria-label="Menu chính">
      {items.map((n) => {
        const path = n.to.split('?')[0]!;
        const on = !!scope && (n.end ? pathname === path : pathname.startsWith(path.replace(/\/(overview|general)$/, '')));
        return (
          <NavLink key={n.id} to={n.to} className={on ? 'on' : ''}>
            {n.label}
          </NavLink>
        );
      })}
      <NavLink to="/bot" className={pathname.startsWith('/bot') ? 'on' : ''}>
        Bot
      </NavLink>
      {canOpenBot(user, 'kenh') && (
        <NavLink to="/connect" className={pathname.startsWith('/connect') ? 'on' : ''}>
          Connect
        </NavLink>
      )}
    </nav>
  );
}

/** Vai cao nhất của người đăng nhập: Quản trị/Quản lý theo tài khoản, còn lại theo phạm vi gian; không có phạm vi nào = Mất quyền. */
export function accountRoleLabel(user: User): string {
  if (user.role === 'admin' || user.role === 'manager') return ROLE_LABEL[user.role];
  if (!user.scopes) return ROLE_LABEL[user.role];
  const rank: Record<Role, number> = { agent: 1, lead: 2, reviewer: 2, manager: 3, admin: 4 };
  const best = user.scopes.reduce<Role | null>((b, s) => (!b || rank[s.role] > rank[b] ? s.role : b), user.role === 'reviewer' ? 'reviewer' : null);
  return best ? ROLE_LABEL[best] : 'Mất quyền';
}

function AccountCard({ user }: { user: User }) {
  const linked = user.lark_linked ?? !!(user.lark_name || user.lark_email);
  const name = user.lark_name || user.display_name;
  const role = accountRoleLabel(user);
  return (
    <div className="pk-acc-card">
      <UserAvatar userId={user.id} name={name} size={32} badge={14} lark={linked} noPhoto={!user.has_avatar} />
      <span className="pk-acc-card-text">
        <div className="pk-acc-card-name" title={name}>{name}</div>
        <div className="pk-acc-card-sub">{linked ? `${user.lark_email ? `${user.lark_email} · ` : ''}${role}` : 'Chưa liên kết Lark'}</div>
      </span>
    </div>
  );
}

export function PkShell({ user, onLogout, bare = false }: { user: User; onLogout: () => void; bare?: boolean }) {
  const navigate = useNavigate();
  const pages = useApi<PagesResponse>('/pages');
  const summary = useApi<{ unread_total: number; by_page: { page_id: number; unread: number }[]; unassigned: number; needs_check: number; mine: number }>('/inbox/summary');
  // Số chưa đọc và số việc ở chuông cập nhật mỗi 30 giây
  const reloadSummary = summary.reload;
  useEffect(() => {
    const t = window.setInterval(reloadSummary, 30_000);
    return () => window.clearInterval(t);
  }, [reloadSummary]);
  const list = (pages.data?.groups ?? []).flatMap((g) => g.pages);
  const unreadOf = (id: number) => summary.data?.by_page.find((p) => p.page_id === id)?.unread ?? 0;
  const scope = usePageScope();
  const currentPage = scope.merged ? undefined : list.find((p) => p.id === scope.ids[0]);
  const scopeSig = `${scope.key}:${scope.ids.join(',')}`;
  useEffect(() => rememberScope(scope), [scopeSig]);
  // Menu tài khoản tách riêng khỏi menu chọn trang (yêu cầu 03/12 01:57)
  const accountMenu = {
    items: [
      { key: 'account', label: <AccountCard user={user} />, style: { cursor: 'default', height: 'auto' } },
      { type: 'divider' as const },
      { key: 'logout', icon: <SignOut size={16} />, label: 'Đăng xuất', onClick: onLogout },
    ],
  };
  const larkName = user.lark_name || user.display_name;
  const pageLabel = scope.merged ? `Gộp ${scope.ids.length} trang` : bare || !currentPage ? 'Chọn trang' : currentPage.name;
  return (
    <AuthCtx.Provider value={user}>
      <ConfigProvider theme={pkTheme} locale={viVN}>
        <div className="pk-root" style={{ fontFamily: PK.font }}>
          <header className="pk-topbar">
            <div className="pk-topbar-in">
              <a className="pk-brand" href="/admin/dashboard" onClick={(e) => { e.preventDefault(); navigate('/dashboard'); }}>
                <img className="pk-brand-logo" src={`${import.meta.env.BASE_URL}logo.png`} alt="" width={28} height={28} />
                botHub
              </a>
              {!bare && <TopNav unread={summary.data?.unread_total ?? 0} />}
              <div className="pk-topright">
                {/* 1. Nút chọn trang: logo của trang đang mở (chưa chọn hoặc gộp trang: biểu tượng lưới), tên trang, mũi tên; bấm mở bảng chọn theo nền tảng */}
                <PagePicker
                  pages={list}
                  current={currentPage}
                  label={pageLabel}
                  grid={scope.merged || bare}
                  unreadOf={unreadOf}
                  onPick={(p) => navigate(`/p/${p.id}`)}
                  mergedIds={scope.merged ? scope.ids : []}
                  onMerge={(ids) => navigate(ids.length < MERGE_MIN ? `/p/${ids[0]}` : mergePath(ids))}
                  onGroups={() => navigate('/dashboard?merge=1')}
                  onOpened={pages.reload}
                />
                {/* 2. Lời chào + ảnh Lark, bấm mở menu tài khoản */}
                <Dropdown menu={accountMenu} trigger={['click']} placement="bottomRight" overlayClassName="pk-acc-menu">
                  <button type="button" className="pk-hello" aria-label={`Tài khoản ${larkName}`}>
                    <span className="pk-hello-text">
                      <span className="pk-hello-hi">Xin chào,</span>
                      <span className="pk-hello-name" title={larkName}>{larkName}</span>
                    </span>
                    <span className="pk-hello-ava"><UserAvatar userId={user.id} name={larkName} size={36} lark={false} noPhoto={!user.has_avatar} /></span>
                  </button>
                </Dropdown>
                <NotifyBell counts={summary.data ? { unassigned: summary.data.unassigned, needs_check: summary.data.needs_check, mine: summary.data.mine } : null} />
              </div>
            </div>
          </header>
          <div className="pk-body">{atLeast(user, 'agent') ? <Outlet /> : null}</div>
        </div>
      </ConfigProvider>
    </AuthCtx.Provider>
  );
}
