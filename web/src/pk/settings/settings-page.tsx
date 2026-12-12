// Cài đặt theo gian kiểu Pancake: /p/:pageKey/setting/:section. Cột mục trái (14 mục), bên phải là các thẻ trắng của mục đang chọn.
import { App as AntApp, Alert, Button, ConfigProvider, Empty, Skeleton } from 'antd';
import { ArrowsClockwise, ChatTeardropText, Megaphone, Translate, ClockCounterClockwise, GearSix, Sparkle, Monitor, Phone, Tag as TagIcon, UserGear, UsersThree, Wrench } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { scopePath, usePageScope } from '../page-scope';
import { pkPageTheme } from '../theme';
import { GeneralSection } from './section-general';
import { BroadcastSection } from './section-broadcast';
import { HistorySection } from './section-history';
import { PermissionsSection } from './section-permissions';
import { ReplySection } from './section-reply';
import { RotationSection } from './section-rotation';
import { AgentAiSection, CallSection, DisplaySection, TranslatorSection } from './section-simple';
import { TagSection } from './section-tag';
import { ToolsSection } from './section-tools';
import { StaffSection } from './section-staff';
import { SettingsProvider, useSettings } from './settings-context';
import './settings.css';

interface SectionDef {
  key: string;
  label: string;
  icon: ReactNode;
  beta?: boolean;
  wide?: boolean;
  /** Mục tự vẽ tiêu đề (có nút trên đầu) */
  ownHead?: boolean;
  /** Mục tự báo quyền (cần vai khác Trưởng nhóm CS): không hiện dòng báo chung */
  ownRole?: boolean;
  body: ReactNode;
}

const I = 20;
export const SECTIONS: SectionDef[] = [
  { key: 'general', label: 'Cài đặt chung', icon: <GearSix size={I} />, body: <GeneralSection /> },
  { key: 'tag', label: 'Thẻ hội thoại', icon: <TagIcon size={I} />, wide: true, body: <TagSection /> },
  { key: 'ai', label: 'Agent AI', icon: <Sparkle size={I} />, wide: true, ownRole: true, body: <AgentAiSection /> },
  { key: 'translator', label: 'Translator', icon: <Translate size={I} />, wide: true, ownRole: true, body: <TranslatorSection /> },
  { key: 'reply', label: 'Hỗ trợ trả lời', icon: <ChatTeardropText size={I} />, wide: true, body: <ReplySection /> },
  { key: 'display', label: 'Giao diện', icon: <Monitor size={I} />, body: <DisplaySection /> },
  { key: 'call', label: 'Cuộc gọi', icon: <Phone size={I} />, body: <CallSection /> },
  { key: 'round-robin', label: 'Chế độ xoay vòng', icon: <ArrowsClockwise size={I} />, wide: true, ownHead: true, body: <RotationSection /> },
  { key: 'tools', label: 'Công cụ', icon: <Wrench size={I} />, body: <ToolsSection /> },
  { key: 'broadcast', label: 'Gửi tin hàng loạt', icon: <Megaphone size={I} />, wide: true, ownHead: true, ownRole: true, body: <BroadcastSection /> },
  { key: 'staff', label: 'Nhân viên', icon: <UsersThree size={I} />, wide: true, ownHead: true, body: <StaffSection /> },
  { key: 'setting_permissions', label: 'Phân quyền', icon: <UserGear size={I} />, wide: true, ownHead: true, body: <PermissionsSection /> },
  { key: 'update_histories', label: 'Lịch sử', icon: <ClockCounterClockwise size={I} />, wide: true, body: <HistorySection /> },
];

function Body({ section }: { section: SectionDef }) {
  const { bundle } = useSettings();
  return (
    <>
      {!section.ownHead && <div className="pk-set-head"><h2 className="pk-set-title">{section.label}</h2></div>}
      {!bundle.can_system && !section.ownRole && (
        <Alert
          className="pk-set-banner"
          type="info"
          showIcon
          message={bundle.can_edit ? 'Cài đặt hệ thống của gian chỉ Quản trị sửa được. Bạn đổi được các tuỳ chọn thông báo, hiển thị và cách dùng trả lời nhanh.' : `Bạn có vai ${bundle.role_label} nên chỉ xem được cài đặt.`}
        />
      )}
      {section.body}
    </>
  );
}

export function SettingsPage() {
  const { section: key } = useParams();
  const scope = usePageScope();
  const navigate = useNavigate();
  const section = SECTIONS.find((s) => s.key === key);
  // Đường dẫn cũ của mục "Bình luận → nhắn riêng": nay cài ở trang Bài viết
  if (key === 'comment-rules') return <Navigate to={scopePath(scope, 'post')} replace />;
  // Mục Up AOV nay là nguồn riêng của từng bot: nút "Up AOV" ở dòng mỗi bot trong Bot › Cài đặt bot
  if (key === 'up-aov') return <Navigate to="/bot/cai-dat" replace />;
  if (!section) return <Navigate to={scopePath(scope, 'setting/general')} replace />;
  const menu = (
    <nav className="pk-set-menu" aria-label="Mục cài đặt">
      <div className="pk-set-menu-title">Cài đặt</div>
      {SECTIONS.map((s) => (
        <button
          key={s.key}
          type="button"
          className={`pk-set-menu-item${s.key === section.key ? ' on' : ''}`}
          aria-current={s.key === section.key ? 'page' : undefined}
          onClick={() => navigate(scopePath(scope, `setting/${s.key}`))}
        >
          {s.icon}
          <span className="lb">{s.label}</span>
          {s.beta && <span className="pk-set-beta">Beta</span>}
        </button>
      ))}
    </nav>
  );
  const pageId = scope.ids[0];
  return (
    <ConfigProvider theme={pkPageTheme}>
    <AntApp style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      <div className="pk-set">
        <div className="pk-set-frame">
        {menu}
        <div className="pk-set-content">
        <main className={`pk-set-main${section.wide ? ' wide' : ''}`}>
          {scope.merged || !pageId ? (
            <Empty description="Cài đặt áp dụng cho từng gian. Chọn một gian để mở." image={Empty.PRESENTED_IMAGE_SIMPLE}>
              <Button type="primary" onClick={() => navigate('/dashboard')}>Về Bảng điều khiển</Button>
            </Empty>
          ) : (
            <SettingsProvider
              pageId={pageId}
              fallback={({ loading, error, retry }) =>
                loading ? <Skeleton active paragraph={{ rows: 8 }} /> : <Alert type="error" showIcon message={error ?? 'Không tải được cài đặt'} action={<Button size="small" onClick={retry}>Thử lại</Button>} />
              }
            >
              <Body key={`${pageId}-${section.key}`} section={section} />
            </SettingsProvider>
          )}
        </main>
        </div>
        </div>
      </div>
    </AntApp>
    </ConfigProvider>
  );
}
