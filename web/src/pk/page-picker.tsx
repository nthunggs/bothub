// Nút "Chọn trang" trên thanh trên: bấm mở bảng chọn có hàng tab ngang theo nền tảng (số trang, số tin chưa đọc), ô tìm,
// và các trang của nền tảng đang chọn xếp hai cột. Bấm tên trang thì mở trang đó; tích ô vuông (từng trang, hoặc ô ở tên nền tảng
// để chọn cả nền tảng) rồi bấm Gộp để xem chung nhiều trang.
import { Badge, Button, Checkbox, Input, Popover } from 'antd';
import { CaretDown, MagnifyingGlass, SquaresFour } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { PlatformLogo, platformStyle } from '../pages/inbox/platform';
import type { PageItem } from '../types';
import { PageLogoImg, pageLogoSrc } from './page-avatar-img';

const ALL = '';
/** Thứ tự tab; nền tảng ngoài danh sách đứng sau, theo thứ tự xuất hiện. */
const ORDER = ['facebook', 'instagram', 'whatsapp', 'whatsapp_qr', 'threads', 'shopee', 'tiktok_shop', 'tiktok', 'zalo_oa', 'zalo_personal', 'google'];
/** Bỏ dấu, chữ thường để tìm không cần gõ dấu. */
const fold = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();

interface Props {
  /** Gọi mỗi lần mở bảng chọn, để nơi dùng tải lại danh sách trang */
  onOpened?: () => void;
  pages: PageItem[];
  /** Trang đang mở (không có khi gộp trang hoặc chưa chọn) */
  current?: PageItem;
  label: string;
  /** Hiện biểu tượng lưới thay logo trang (gộp trang, chưa chọn) */
  grid: boolean;
  unreadOf: (id: number) => number;
  /** Trang đang gộp (đang ở chế độ gộp trang): mở bảng ra là đã tích sẵn */
  mergedIds: number[];
  onPick: (p: PageItem) => void;
  /** Gộp các trang đã tích */
  onMerge: (ids: number[]) => void;
  /** Mở hộp gộp trang đầy đủ (có nhóm đã lưu) */
  onGroups: () => void;
}

function PageRow({ page: p, on, unread, checked, onPick, onCheck }: { page: PageItem; on: boolean; unread: number; checked: boolean; onPick: () => void; onCheck: (v: boolean) => void }) {
  return (
    <div className={`pk-pp-item${on ? ' on' : ''}${checked ? ' checked' : ''}`}>
      <Checkbox checked={checked} aria-label={`Chọn ${p.name} để gộp`} onChange={(e) => onCheck(e.target.checked)} />
      <button type="button" className="pk-pp-open" aria-current={on ? 'page' : undefined} onClick={onPick} title={`Mở ${p.name}`}>
        <span className="pk-pp-ava" style={{ background: platformStyle(p.platform).tile }}>
          <PageLogoImg src={pageLogoSrc(p)}>{([...p.name.trim()][0] ?? '?').toUpperCase()}</PageLogoImg>
        </span>
        <span className="pk-pp-name">{p.name}</span>
        {unread > 0 && <Badge count={unread} size="small" />}
      </button>
    </div>
  );
}

export function PagePicker({ pages, current, label, grid, unreadOf, mergedIds, onPick, onMerge, onGroups, onOpened }: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<string>(ALL);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const toggle = (ids: number[], v: boolean): void => setPicked((cur) => (v ? [...new Set([...cur, ...ids])] : cur.filter((id) => !ids.includes(id))));
  const platforms = useMemo(() => {
    const seen = [...new Set(pages.map((p) => p.platform))];
    return seen.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  }, [pages]);
  const q = fold(query.trim());
  const match = (p: PageItem): boolean => !q || fold(`${p.name} ${p.code ?? ''}`).includes(q);
  const unreadSum = (list: PageItem[]): number => list.reduce((n, p) => n + unreadOf(p.id), 0);
  // Đang tìm thì tìm trên mọi nền tảng, không bó trong tab đang mở
  const shown = (q ? platforms : tab === ALL ? platforms : [tab]).map((pf) => ({ pf, list: pages.filter((p) => p.platform === pf && match(p)) })).filter((g) => g.list.length > 0);

  const onOpen = (v: boolean): void => {
    setOpen(v);
    // Mở bảng thì tải lại danh sách trang: trang vừa nối ở Connect hiện ngay, không phải tải lại cả trang
    if (v) onOpened?.();
    // Mở ra ở nền tảng của trang đang xem
    if (v) {
      setTab(current && platforms.length > 1 ? current.platform : ALL);
      setQuery('');
      setPicked(mergedIds);
    }
  };
  const pick = (p: PageItem): void => {
    setOpen(false);
    onPick(p);
  };

  const panel = (
    <div className="pk-pp">
      <Input
        allowClear
        autoFocus
        prefix={<MagnifyingGlass size={16} />}
        placeholder="Tìm trang theo tên hoặc ký hiệu"
        aria-label="Tìm trang theo tên hoặc ký hiệu"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {platforms.length > 1 && (
        <div className="pk-pp-tabs" role="tablist" aria-label="Nền tảng">
          <button type="button" role="tab" aria-selected={!q && tab === ALL} className={!q && tab === ALL ? 'on' : ''} onClick={() => { setTab(ALL); setQuery(''); }}>
            Tất cả <span className="pk-pp-count">{pages.length}</span>
            {unreadSum(pages) > 0 && <Badge count={unreadSum(pages)} size="small" />}
          </button>
          {platforms.map((pf) => {
            const list = pages.filter((p) => p.platform === pf);
            const on = !q && tab === pf;
            const nPicked = list.filter((p) => picked.includes(p.id)).length;
            return (
              <button key={pf} type="button" role="tab" aria-selected={on} className={on ? 'on' : ''} onClick={() => { setTab(pf); setQuery(''); }}>
                <PlatformLogo platform={pf} size={18} />
                {platformStyle(pf).label} <span className="pk-pp-count">{list.length}</span>
                {nPicked > 0 && <span className="pk-pp-picked" title={`Đã chọn ${nPicked} trang để gộp`}>✓ {nPicked}</span>}
                {unreadSum(list) > 0 && <Badge count={unreadSum(list)} size="small" />}
              </button>
            );
          })}
        </div>
      )}
      <div className="pk-pp-body">
        {shown.length === 0 && <p className="pk-pp-empty">{q ? `Không có trang nào khớp "${query.trim()}".` : 'Chưa có trang nào.'}</p>}
        {shown.map(({ pf, list }) => {
          const ids = list.map((p) => p.id);
          const n = ids.filter((id) => picked.includes(id)).length;
          return (
            <section key={pf}>
              <div className="pk-pp-group">
                <Checkbox
                  checked={n > 0 && n === ids.length}
                  indeterminate={n > 0 && n < ids.length}
                  onChange={(e) => toggle(ids, e.target.checked)}
                >
                  <span className="pk-pp-group-label">
                    <PlatformLogo platform={pf} size={16} />
                    {platformStyle(pf).label}
                    <span className="pk-pp-count">Chọn cả {ids.length} trang</span>
                  </span>
                </Checkbox>
              </div>
              <div className="pk-pp-grid">
                {list.map((p) => (
                  <PageRow key={p.id} page={p} on={p.id === current?.id} unread={unreadOf(p.id)} checked={picked.includes(p.id)} onPick={() => pick(p)} onCheck={(v) => toggle([p.id], v)} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <div className="pk-pp-foot">
        <SquaresFour size={16} />
        {picked.length === 0 ? (
          <>
            <span className="pk-bot-muted">Tích ô vuông để chọn nhiều trang, hoặc cả một nền tảng, rồi gộp xem chung.</span>
            <span style={{ flex: 1 }} />
            <Button size="small" type="link" onClick={() => { setOpen(false); onGroups(); }}>Nhóm đã lưu</Button>
          </>
        ) : (
          <>
            <span>Đã chọn <b>{picked.length}</b> trang</span>
            <span style={{ flex: 1 }} />
            <Button size="small" onClick={() => setPicked([])}>Bỏ chọn</Button>
            <Button size="small" type="primary" onClick={() => { setOpen(false); onMerge(picked); }}>
              {picked.length === 1 ? 'Mở trang đã chọn' : `Gộp ${picked.length} trang`}
            </Button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <Popover open={open} onOpenChange={onOpen} trigger="click" placement="bottomRight" arrow={false} content={panel} overlayClassName="pk-pp-pop" destroyTooltipOnHide>
      <button type="button" className={`pk-pagepick${open ? ' open' : ''}`} aria-haspopup="dialog" aria-expanded={open}>
        <span className="pk-pagepick-ico" aria-hidden>
          {grid || !current ? (
            <SquaresFour size={18} weight="bold" />
          ) : pageLogoSrc(current) ? (
            <PageLogoImg src={pageLogoSrc(current)}><PlatformLogo platform={current.platform} size={20} /></PageLogoImg>
          ) : (
            <PlatformLogo platform={current.platform} size={20} />
          )}
        </span>
        <span className="pk-pagepick-text" title={label}>{label}</span>
        <CaretDown size={14} aria-hidden />
      </button>
    </Popover>
  );
}
