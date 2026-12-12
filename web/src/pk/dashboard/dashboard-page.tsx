// Bảng điều khiển: chọn một gian hoặc gộp nhiều gian trước khi vào hội thoại.
import { ArrowClockwise, CaretDown, ChatTeardropText, GearSix, MagnifyingGlass, PlugsConnected, Robot, SignIn, SquaresFour, Tag as TagIcon, UsersThree } from '@phosphor-icons/react';
import { Alert, Button, ConfigProvider, Dropdown, Empty, Input, Skeleton, Tooltip, message } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { PlatformLogo, platformStyle, shopCode } from '../../pages/inbox/platform';
import { pkPageTheme } from '../theme';
import { matchPage, MERGE_MIN, mergePath, pagesOfTab, pinnedFirst, platformTabs, tabLabelOverride, toggleAllIn, toggleId } from './dashboard-lib';
import './dashboard.css';
import { MergeModal } from './merge-modal';
import { PageCard } from './page-card';
import type { DashboardPage, DashboardResponse } from './types';

export function DashboardPage() {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const dash = useApi<DashboardResponse>('/pk/dashboard');
  const summary = useApi<{ by_page: { page_id: number; unread: number }[] }>('/inbox/summary');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('all');
  const [showHidden, setShowHidden] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [selected, setSelected] = useState<number[]>([]);

  const all = dash.data?.pages ?? [];
  const unreadOf = (id: number): number => summary.data?.by_page.find((p) => p.page_id === id)?.unread ?? 0;
  const codeOf = (p: DashboardPage): string => shopCode(p.platform, p.name, p.code);
  // Đã tải xong, không có gian nào trong phạm vi và không phải Quản trị: tài khoản chưa được phân quyền
  const noAccess = dash.data !== null && all.length === 0 && !dash.data.can_connect;
  // Gian mở trang Cài đặt: gian ghim đầu tiên, không có thì gian đầu danh sách
  const settingsPage = pinnedFirst(all)[0] ?? null;
  const hiddenCount =all.filter((p) => p.hidden).length;
  const live = useMemo(() => all.filter((p) => !p.hidden), [all]);
  const searched = useMemo(() => (showHidden ? all.filter((p) => p.hidden) : live).filter((p) => matchPage(p, q, codeOf)), [all, live, q, showHidden]);
  const tabs = useMemo(() => platformTabs(searched), [searched]);
  const activeTab = tabs.some((t) => t.key === tab) ? tab : 'all';
  const cards = useMemo(() => pinnedFirst(pagesOfTab(searched, activeTab)), [searched, activeTab]);
  // Chỉ giữ id còn tồn tại (gian bị ẩn/đổi quyền sau khi tải lại thì tự rơi khỏi vùng chọn)
  const picked = useMemo(() => selected.filter((id) => all.some((p) => p.id === id)), [selected, all]);
  const cardIds = cards.map((p) => p.id);
  const mergeOpen = sp.get('merge') === '1';
  // Esc bỏ chọn (hộp gộp trang tự đóng bằng Esc của nó nên không chen vào)
  useEffect(() => {
    if (!picked.length || mergeOpen) return;
    const h = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setSelected([]);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [picked.length, mergeOpen]);

  const refresh = (): void => {
    dash.reload();
    summary.reload();
  };

  const setPref = async (p: DashboardPage, patch: { pinned?: boolean; hidden?: boolean }): Promise<void> => {
    setBusyId(p.id);
    try {
      await api(`/pk/dashboard/prefs/${p.id}`, { method: 'PUT', body: patch });
      dash.reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusyId(null);
    }
  };

  const closeMerge = (): void => {
    const next = new URLSearchParams(sp);
    next.delete('merge');
    setSp(next, { replace: true });
  };
  const openMerge = (): void => setSp(new URLSearchParams({ ...Object.fromEntries(sp), merge: '1' }), { replace: true });

  const header = (
    <div className="pk-db-task">
      <h1 className="pk-db-title">Bảng điều khiển</h1>
      {noAccess ? null : (
        <div className="pk-db-bar">
          <Input className="pk-db-search" allowClear placeholder="Tìm kiếm" prefix={<MagnifyingGlass size={20} />} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="sp" />
          <Tooltip title="Làm mới">
            <Button className="pk-db-icon-btn" aria-label="Làm mới" icon={<ArrowClockwise size={20} className={dash.loading ? 'pk-spin' : undefined} />} onClick={refresh} />
          </Tooltip>
          {dash.data?.can_connect ? (
            <Button className="pk-db-btn" icon={<PlugsConnected size={20} />} onClick={() => navigate('/connect')}>
              Kết nối
            </Button>
          ) : null}
          <Button className="pk-db-btn" icon={<SquaresFour size={20} />} onClick={openMerge}>
            Gộp trang
          </Button>
          {/* Cài đặt từ Bảng điều khiển (yêu cầu 03/12 01:26): cài đặt chung theo gian đầu tiên (thẻ, mẫu, nhân viên dùng chung mọi gian) */}
          {settingsPage ? (
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              menu={{
                items: [
                  { key: 'general', icon: <GearSix size={18} />, label: 'Cài đặt chung' },
                  { key: 'tag', icon: <TagIcon size={18} />, label: 'Thẻ hội thoại' },
                  { key: 'reply', icon: <ChatTeardropText size={18} />, label: 'Mẫu trả lời nhanh' },
                  { key: 'staff', icon: <UsersThree size={18} />, label: 'Nhân viên và phân quyền' },
                  ...(dash.data?.can_connect ? [{ type: 'divider' as const }, { key: 'bot', icon: <Robot size={18} />, label: 'Cài đặt bot' }] : []),
                ],
                onClick: ({ key }) => navigate(key === 'bot' ? '/bot/cai-dat' : `/p/${settingsPage.id}/setting/${key}`),
              }}
            >
              <Button className="pk-db-btn" icon={<GearSix size={20} />}>
                Cài đặt <CaretDown size={14} />
              </Button>
            </Dropdown>
          ) : null}
        </div>
      )}
    </div>
  );

  return (
    <ConfigProvider theme={pkPageTheme}>
    <div className="pk-db">
      <div className="pk-db-wrap">
        {header}
        {noAccess ? (
          <div className="pk-db-panel">
            {/* Tài khoản đã có nhưng chưa được cấp gian nào (vừa đăng nhập Lark lần đầu) */}
            <Empty description={<><div style={{ fontWeight: 500 }}>Tài khoản của bạn chưa được phân quyền</div><div className="pk-db-hint">Nhờ Quản trị cấp quyền ở Cài đặt &gt; Phân quyền, rồi đăng nhập lại.</div></>} />
          </div>
        ) : dash.error ? (
          <div className="pk-db-panel">
            <Alert type="error" showIcon message={dash.error} action={<Button size="small" onClick={refresh}>Thử lại</Button>} />
          </div>
        ) : dash.loading && !dash.data ? (
          <div className="pk-db-panel">
            <div className="pk-db-grid">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton.Button key={i} active block style={{ height: 84 }} />
              ))}
            </div>
          </div>
        ) : (
          <>
            <div className="pk-db-filter" role="tablist">
              {tabs.map((t) => (
                <button key={t.key} type="button" role="tab" aria-selected={t.key === activeTab} className={`pk-db-tab${t.key === activeTab ? ' on' : ''}`} onClick={() => setTab(t.key)}>
                  {t.key === 'all' ? (
                    <span className="pk-db-tab-ico all"><SquaresFour size={16} weight="fill" /></span>
                  ) : (
                    <span className="pk-db-tab-ico"><PlatformLogo platform={t.key} size={20} /></span>
                  )}
                  <span className="pk-db-tab-label">{t.key === 'all' ? 'Tất cả' : tabLabelOverride(t.key) ?? platformStyle(t.key).label}</span>
                  <span className="n">{t.count}</span>
                </button>
              ))}
            </div>
            <div className="pk-db-panel">
              {cards.length ? (
                <div className={`pk-db-grid${picked.length ? ' selmode' : ''}`}>
                  {cards.map((p) => (
                    <PageCard
                      key={p.id}
                      page={p}
                      unread={unreadOf(p.id)}
                      busy={busyId === p.id}
                      selected={picked.includes(p.id)}
                      onToggle={() => setSelected(toggleId(picked, p.id))}
                      onOpen={() => navigate(`/p/${p.id}`)}
                      onPin={() => void setPref(p, { pinned: !p.pinned })}
                      onHide={() => void setPref(p, { hidden: !p.hidden })}
                    />
                  ))}
                </div>
              ) : activeTab !== 'all' && !showHidden && !all.some((p) => p.platform === activeTab) ? (
                <Empty description={<><div style={{ fontWeight: 500 }}>Chưa có trang {tabLabelOverride(activeTab) ?? platformStyle(activeTab).label}</div><div className="pk-db-hint">{dash.data?.can_connect ? 'Kết nối kênh này để trang xuất hiện ở đây.' : 'Chưa nối kênh này'}</div></>}>
                  {dash.data?.can_connect ? (
                    <Button type="primary" onClick={() => navigate('/connect')}>
                      Kết nối
                    </Button>
                  ) : null}
                </Empty>
              ) : (
                <Empty description={all.length ? 'Không thấy trang nào' : 'Chưa có trang nào'}>
                  {!all.length && dash.data?.can_connect ? (
                    <Button type="primary" onClick={() => navigate('/connect')}>
                      Kết nối
                    </Button>
                  ) : null}
                </Empty>
              )}
              {hiddenCount > 0 ? (
                <div className="pk-db-foot">
                  <Button type="link" size="small" onClick={() => setShowHidden((v) => !v)}>
                    {showHidden ? 'Quay lại danh sách trang' : `Trang đã ẩn (${hiddenCount})`}
                  </Button>
                </div>
              ) : null}
            </div>
          </>
        )}
        {picked.length > 0 && !noAccess ? (
          <div className="pk-db-selbar" role="region" aria-label="Trang đã chọn">
            <span className="cnt">Đã chọn {picked.length} trang</span>
            <Button type="link" size="small" disabled={!cardIds.length} onClick={() => setSelected(toggleAllIn(picked, cardIds))}>
              Chọn tất cả trong tab này
            </Button>
            <Button type="link" size="small" onClick={() => setSelected([])}>
              Bỏ chọn
            </Button>
            <span className="sp" />
            <Tooltip title={picked.length < MERGE_MIN ? `Chọn từ ${MERGE_MIN} trang trở lên để gộp` : undefined}>
              <span>
                <Button type="primary" icon={<SignIn size={18} />} disabled={picked.length < MERGE_MIN} onClick={() => navigate(mergePath(picked))}>
                  Gộp {picked.length} trang
                </Button>
              </span>
            </Tooltip>
          </div>
        ) : null}
      </div>
      <MergeModal
        open={mergeOpen && !noAccess}
        pages={live}
        groups={dash.data?.groups ?? []}
        unreadOf={unreadOf}
        onClose={closeMerge}
        onChanged={dash.reload}
        onEnter={(path) => navigate(path)}
      />
    </div>
    </ConfigProvider>
  );
}
