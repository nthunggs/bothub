// Hộp "Chế độ gộp trang" 926 rộng (do-pancake/dashboard.md): tab nhóm kiểu tab trình duyệt (Mặc định + nhóm đã lưu, "+"), chọn tất cả, ô tìm trang, lưới 3 cột, chân hộp gợi ý phím và nút "Vào chế độ gộp trang".
import { CheckCircle, CursorClick, Funnel, MagnifyingGlass, PencilSimple, Plus, SignIn, X } from '@phosphor-icons/react';
import { Button, Checkbox, Empty, Input, Modal, Tooltip, message } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg } from '../../api';
import { PlatformLogo, platformStyle, shopCode } from '../../pages/inbox/platform';
import { matchPage, MERGE_MIN, mergePath, pagesOfTab, platformTabs, tabLabelOverride, toggleAllIn, toggleId } from './dashboard-lib';
import { PageCard } from './page-card';
import type { DashboardPage, PageGroup } from './types';

const DEFAULT_KEY = 'default';
const PLAT_PREFIX = 'p:';

interface Props {
  open: boolean;
  pages: DashboardPage[];
  groups: PageGroup[];
  unreadOf: (id: number) => number;
  onClose: () => void;
  onChanged: () => void;
  onEnter: (path: string) => void;
}

export function MergeModal({ open, pages, groups, unreadOf, onClose, onChanged, onEnter }: Props) {
  const [tab, setTab] = useState(DEFAULT_KEY);
  const [picked, setPicked] = useState<number[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const group = groups.find((g) => String(g.id) === tab) ?? null;
  const platform = tab.startsWith(PLAT_PREFIX) ? tab.slice(PLAT_PREFIX.length) : null;
  const wasGroup = useRef(false);

  // Đổi tab: nhóm đã lưu nạp danh sách của nhóm. Giữa "Mặc định" và các tab nền tảng thì giữ nguyên vùng chọn (chọn Shopee rồi sang Facebook vẫn còn tích Shopee); rời nhóm hoặc mở lại hộp thì bắt đầu trống
  useEffect(() => {
    if (group) setPicked(group.page_ids);
    else if (wasGroup.current || !open) setPicked([]);
    wasGroup.current = !!group;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, open]);
  useEffect(() => {
    if (open) return;
    setTab(DEFAULT_KEY);
    setQ('');
  }, [open]);
  // Tab nhóm đã bị xoá thì về "Mặc định"; tab nền tảng (p:…) không phải nhóm nên phải bỏ qua, nếu không bấm tab nền tảng nào cũng bị đưa về
  useEffect(() => {
    if (tab !== DEFAULT_KEY && !group && !platform) setTab(DEFAULT_KEY);
  }, [tab, group, platform]);

  const platTabs = useMemo(() => platformTabs(pages).filter((t) => t.key !== 'all' && t.count > 0), [pages]);
  const tabPages = useMemo(() => (platform ? pagesOfTab(pages, platform) : pages), [pages, platform]);
  const shown = useMemo(() => tabPages.filter((p) => matchPage(p, q, (x) => shopCode(x.platform, x.name, x.code))), [tabPages, q]);
  const shownIds = shown.map((p) => p.id);
  const pickedShown = shownIds.filter((id) => picked.includes(id)).length;

  const save = async (ids: number[]): Promise<void> => {
    setPicked(ids);
    if (!group) return;
    try {
      await api(`/pk/dashboard/groups/${group.id}`, { method: 'PATCH', body: { page_ids: ids } });
      onChanged();
    } catch (e) {
      message.error(errMsg(e));
      setPicked(group.page_ids);
    }
  };
  const toggle = (id: number): Promise<void> => save(toggleId(picked, id));
  const toggleAll = (): Promise<void> => save(toggleAllIn(picked, shownIds));

  // Phím tắt chọn tất cả (Ctrl/⌘ + A) khi không đang gõ trong ô tìm
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        void toggleAll();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const addGroup = async (): Promise<void> => {
    setBusy(true);
    try {
      let n = groups.length + 1;
      while (groups.some((g) => g.name === `Nhóm ${n}`)) n++;
      const r = await api<{ group: PageGroup }>('/pk/dashboard/groups', { method: 'POST', body: { name: `Nhóm ${n}`, page_ids: [] } });
      onChanged();
      setTab(String(r.group.id));
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const removeGroup = (id: number): void => {
    Modal.confirm({
      title: 'Xoá nhóm này?',
      content: 'Chỉ xoá nhóm đã lưu, các trang vẫn còn.',
      okText: 'Xoá',
      cancelText: 'Không',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await api(`/pk/dashboard/groups/${id}`, { method: 'DELETE' });
          setTab(DEFAULT_KEY);
          onChanged();
        } catch (e) {
          message.error(errMsg(e));
        }
      },
    });
  };

  const rename = (g: PageGroup): void => {
    let name = g.name;
    Modal.confirm({
      title: 'Đổi tên nhóm',
      content: <Input defaultValue={g.name} maxLength={40} onChange={(e) => (name = e.target.value)} autoFocus />,
      okText: 'Lưu',
      cancelText: 'Huỷ',
      onOk: async () => {
        try {
          await api(`/pk/dashboard/groups/${g.id}`, { method: 'PATCH', body: { name: name.trim() } });
          onChanged();
        } catch (e) {
          message.error(errMsg(e));
          throw e;
        }
      },
    });
  };

  const tabItems = [
    { key: DEFAULT_KEY, label: 'Mặc định', group: null as PageGroup | null, platform: null as string | null },
    ...platTabs.map((t) => ({ key: PLAT_PREFIX + t.key, label: tabLabelOverride(t.key) ?? platformStyle(t.key).label, group: null as PageGroup | null, platform: t.key })),
    ...groups.map((g) => ({ key: String(g.id), label: g.name, group: g, platform: null as string | null })),
  ];
  // Số gian đã chọn nằm trong tab (tab nền tảng đếm riêng nền tảng đó, tab khác đếm tất cả)
  const pickedIn = (plat: string | null): number => (plat ? pagesOfTab(pages, plat).filter((p) => picked.includes(p.id)).length : picked.length);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="Chế độ gộp trang"
      width={926}
      centered
      destroyOnClose
      footer={null}
      className="pk-db-merge"
      classNames={{ mask: 'pk-db-mask' }}
      closeIcon={<X size={20} />}
    >
      <div className="pk-db-mtabs" role="tablist">
        {tabItems.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === tab} className={`pk-db-mtab${t.key === tab ? ' on' : ''}${t.platform ? ' plat' : ''}`} onClick={() => setTab(t.key)} onDoubleClick={() => t.group && rename(t.group)} title={t.group ? 'Bấm đúp để đổi tên nhóm' : undefined}>
            {t.platform ? <PlatformLogo platform={t.platform} size={18} /> : null}
            <span className="lb">{t.label}</span>
            {(t.platform || t.key === tab) && pickedIn(t.platform) > 0 ? <span className="cnt">{pickedIn(t.platform)}</span> : null}
            {t.group ? (
              <span
                className="x"
                role="button"
                aria-label={`Xoá nhóm ${t.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeGroup(t.group!.id);
                }}
              >
                <X size={14} />
              </span>
            ) : null}
          </button>
        ))}
        <span className="sp" />
        <Tooltip title="Thêm nhóm">
          <button type="button" className="pk-db-madd" aria-label="Thêm nhóm" disabled={busy} onClick={() => void addGroup()}>
            <Plus size={18} />
          </button>
        </Tooltip>
      </div>
      <div className="pk-db-mfilter">
        <Checkbox checked={shownIds.length > 0 && pickedShown === shownIds.length} indeterminate={pickedShown > 0 && pickedShown < shownIds.length} onChange={() => void toggleAll()}>
          {platform ? `Chọn tất cả ${shownIds.length} trang ${tabLabelOverride(platform) ?? platformStyle(platform).label}` : 'Chọn tất cả các trang'}
        </Checkbox>
        {group ? (
          <Button className="pk-db-mrename" size="small" type="text" icon={<PencilSimple size={14} />} onClick={() => rename(group)}>
            Đổi tên nhóm
          </Button>
        ) : null}
        <Input className="pk-db-msearch" allowClear placeholder="Tìm kiếm trang" prefix={<MagnifyingGlass size={16} />} suffix={<Funnel size={16} color="#667085" />} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="pk-db-mgrid">
        {shown.length ? (
          <div className="pk-db-grid">
            {shown.map((p) => (
              <PageCard
                key={p.id}
                page={p}
                unread={unreadOf(p.id)}
                selected={picked.includes(p.id)}
                onOpen={() => void toggle(p.id)}
                extra={picked.includes(p.id) ? <CheckCircle className="pk-db-tick" size={18} weight="fill" /> : null}
              />
            ))}
          </div>
        ) : (
          <Empty description="Không thấy trang nào" />
        )}
      </div>
      <div className="pk-db-mfoot">
        <span className="hint">
          <CursorClick size={16} /> Chọn tất cả / bỏ chọn <kbd>{isMac ? 'Cmd' : 'Ctrl'}</kbd> <kbd>A</kbd>
        </span>
        <span className="total">Đã chọn {picked.length} trang</span>
        <Button className="pk-db-enter" icon={<SignIn size={20} />} disabled={picked.length < MERGE_MIN} onClick={() => onEnter(mergePath(picked))}>
          Vào chế độ gộp trang
        </Button>
      </div>
    </Modal>
  );
}
