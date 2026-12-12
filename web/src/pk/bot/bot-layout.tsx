// Khung khu Bot trong PkShell: khung căn giữa như màn Thống kê, cột mục con 280px sát bên trái vùng nội dung (nền #ecedf4).
import { App as AntApp, ConfigProvider } from 'antd';
import { BookOpenText, ChartBar, Chats, Flask, GearSix, PlugsConnected } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useUser } from '../../auth';
import { pkPageTheme } from '../theme';
import { botHome, botMenuFor, botPath, canOpenBot, type BotKey } from './bot-nav';
import { PauseControl } from './pause-control';

const ICON: Record<BotKey, ReactNode> = {
  'tong-quan': <ChartBar size={20} />,
  'hoi-thoai': <Chats size={20} />,
  'so-tay': <BookOpenText size={20} />,
  'thu-bot': <Flask size={20} />,
  kenh: <PlugsConnected size={20} />,
  'cai-dat': <GearSix size={20} />,
};

/** Vào /bot không kèm mục: tới mục đầu tiên vai này dùng được. */
export function BotHome() {
  const to = botHome(useUser());
  return <Navigate to={to ?? '/dashboard'} replace />;
}

/** Chặn theo vai như route cũ: không đủ quyền thì về Bảng điều khiển. */
export function BotGate({ page, children }: { page: BotKey; children: ReactNode }) {
  return canOpenBot(useUser(), page) ? <>{children}</> : <Navigate to="/dashboard" replace />;
}

export function BotLayout() {
  const user = useUser();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const items = botMenuFor(user);
  // Connect (/connect) dùng chung khung trang nhưng không có cột mục Bot bên trái
  const showMenu = !pathname.startsWith('/connect');
  return (
    <ConfigProvider theme={pkPageTheme}>
      <AntApp component={false}>
        <div className="pk-bot">
          <div className={`pk-bot-frame${showMenu ? '' : ' no-menu'}`}>
          {showMenu && (
          <nav className="pk-bot-menu" aria-label="Mục Bot">
            <div className="pk-bot-menu-title">Bot</div>
            {items.map((n) => {
              const on = pathname === botPath(n.key) || pathname.startsWith(`${botPath(n.key)}/`);
              return (
                <button key={n.key} type="button" className={`pk-bot-menu-item${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => navigate(botPath(n.key))}>
                  {ICON[n.key]}
                  <span>{n.label}</span>
                </button>
              );
            })}
            <div className="pk-bot-menu-foot">
              <PauseControl />
            </div>
          </nav>
          )}
          <div className="pk-bot-content">
            {/* Connect không có cột mục Bot nên dùng khung rộng hơn, đủ chỗ cho bảng gian */}
            <main className={`pk-bot-main${showMenu ? '' : ' wide'}`}>
              <Outlet />
            </main>
          </div>
          </div>
        </div>
      </AntApp>
    </ConfigProvider>
  );
}
