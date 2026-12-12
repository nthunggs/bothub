// Khung ứng dụng: kiểm đăng nhập và định tuyến. Toàn bộ giao diện nằm trong PkShell (khung kiểu Pancake).
import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { api, errMsg, takeReturn } from './api';
import { useToast } from './components/toast';
import { LoginPage } from './pages/login';
import { BotGate, BotHome, BotLayout } from './pk/bot/bot-layout';
import { ConnectPage } from './pk/bot/connect-page';
import { ConnectGuideRedirect } from './pk/bot/connect-guide';
import { ConversationsPage } from './pk/bot/conversations-page';
import { NotebookPage } from './pk/bot/notebook-page';
import { OverviewPage } from './pk/bot/overview-page';
import { BotSettingsPage } from './pk/bot/settings-page';
import { TryBotPage } from './pk/bot/try-bot-page';
import { ConversationPage } from './pk/conversation/conversation-page';
import { DashboardPage } from './pk/dashboard/dashboard-page';
import { PostsPage } from './pk/posts/posts-page';
import { SettingsPage as PkSettingsPage } from './pk/settings/settings-page';
import { PkShell } from './pk/shell';
import { StatisticsPage } from './pk/statistics/statistics-page';
import type { User } from './types';

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined); // undefined = đang kiểm
  const toast = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    api<{ user: User }>('/auth/me')
      .then((r) => {
        setUser(r.user);
        // Vừa đăng nhập lại qua hub: về đúng trang đang mở lúc hết phiên
        const back = takeReturn();
        if (back) navigate(back, { replace: true });
      })
      .catch(() => setUser(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const logout = (): void => {
    api('/auth/logout', { method: 'POST' })
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => {
        try {
          sessionStorage.removeItem('ib_drafts');
        } catch {
          // bỏ qua
        }
        setUser(null);
        navigate('/login');
      });
  };

  if (user === undefined) return <div className="boot">Đang mở…</div>;
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/dashboard" replace /> : <LoginPage onLoggedIn={setUser} />} />
      {/* Giao diện kiểu Pancake: /dashboard chọn gian, /p/:pageKey là các màn của gian (pageKey = id, hoặc multi?ids=1,2 khi gộp trang) */}
      <Route element={user ? <PkShell user={user} onLogout={logout} bare /> : <Navigate to="/login" replace />}>
        <Route path="dashboard" element={<DashboardPage />} />
      </Route>
      <Route element={user ? <PkShell user={user} onLogout={logout} /> : <Navigate to="/login" replace />}>
        <Route path="p/:pageKey" element={<ConversationPage />} />
        <Route path="p/:pageKey/post" element={<PostsPage />} />
        {/* Chấm điểm CS: tuyến tĩnh nên thắng :tab; xem ghi chú gắn vào danh sách tab Thống kê trong báo cáo */}
        <Route path="p/:pageKey/statistic/:tab" element={<StatisticsPage />} />
        <Route path="p/:pageKey/setting/:section" element={<PkSettingsPage />} />
      </Route>
      {/* Khu Bot trong cùng khung: /bot/<mục> và /connect (Kênh và page) có cột mục con bên trái */}
      <Route element={user ? <PkShell user={user} onLogout={logout} /> : <Navigate to="/login" replace />}>
        <Route element={<BotLayout />}>
          <Route path="bot" element={<BotHome />} />
          <Route path="bot/tong-quan" element={<BotGate page="tong-quan"><OverviewPage /></BotGate>} />
          <Route path="bot/hoi-thoai" element={<BotGate page="hoi-thoai"><ConversationsPage /></BotGate>} />
          <Route path="bot/so-tay" element={<BotGate page="so-tay"><NotebookPage /></BotGate>} />
          <Route path="bot/thu-bot" element={<BotGate page="thu-bot"><TryBotPage /></BotGate>} />
          <Route path="bot/cai-dat" element={<BotGate page="cai-dat"><BotSettingsPage /></BotGate>} />
          <Route path="bot/kenh" element={<Navigate to="/connect" replace />} />
          <Route path="connect" element={<BotGate page="kenh"><ConnectPage /></BotGate>} />
          <Route path="connect/huong-dan/:platform?" element={<BotGate page="kenh"><ConnectGuideRedirect /></BotGate>} />
        </Route>
      </Route>
      {/* Đường cũ vẫn dùng được: chuyển sang chỗ mới. Hộp thư cũ đã được hộp thư mới (Bảng điều khiển) thay */}
      <Route path="hop-thu" element={<Navigate to="/dashboard" replace />} />
      <Route path="hoi-thoai" element={<Navigate to="/bot/hoi-thoai" replace />} />
      <Route path="so-tay" element={<Navigate to="/bot/so-tay" replace />} />
      <Route path="thu-bot" element={<Navigate to="/bot/thu-bot" replace />} />
      <Route path="cai-dat" element={<Navigate to="/bot/cai-dat" replace />} />
      <Route path="kenh" element={<Navigate to="/connect" replace />} />
      <Route index element={<Navigate to="/dashboard" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
