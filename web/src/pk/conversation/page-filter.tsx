// Lọc theo gian và nền tảng (yêu cầu 03/12 00:40, theo bộ lọc "Tất cả gian" của hộp thư cũ):
// gian nhóm theo nền tảng, có số chưa đọc; chọn gian nào thì mở đúng phạm vi đó (/p/<id> một gian, /p/multi?ids= nhiều gian).
import { Badge, Button, Checkbox, Popover } from 'antd';
import { Storefront } from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApi } from '../../api';
import { PlatformLogo, platformStyle, ShopTag } from '../../pages/inbox/platform';
import { PageLogoImg, pageLogoSrc } from '../page-avatar-img';
import { usePageScope } from '../page-scope';

interface PageLite { id: number; name: string; platform: string; code: string | null; avatar_url?: string | null }

function PagePicker({ pages, unread, picked, onApply }: { pages: PageLite[]; unread: Map<number, number>; picked: number[]; onApply: (ids: number[]) => void }) {
  const [sel, setSel] = useState<number[]>(picked);
  const groups = useMemo(() => {
    const m = new Map<string, PageLite[]>();
    for (const p of pages) (m.get(p.platform) ?? m.set(p.platform, []).get(p.platform)!).push(p);
    return [...m.entries()].sort((a, b) => platformStyle(a[0]).label.localeCompare(platformStyle(b[0]).label, 'vi'));
  }, [pages]);
  const total = pages.reduce((s, p) => s + (unread.get(p.id) ?? 0), 0);
  const allOn = sel.length === pages.length;
  const toggle = (ids: number[], on: boolean): void => setSel((cur) => (on ? [...new Set([...cur, ...ids])] : cur.filter((x) => !ids.includes(x))));
  return (
    <div className="pk-pop pk-page-pop">
      {/* Chỉ danh sách gian cuộn; hàng nút "Bỏ chọn" / "Xem N gian" đứng yên ở đáy để luôn bấm được */}
      <div className="pk-page-list">
        <button type="button" className={`pk-page-all${allOn ? ' on' : ''}`} onClick={() => setSel(allOn ? [] : pages.map((p) => p.id))}>
          <span>Tất cả gian</span>
          {total > 0 && <Badge count={total} overflowCount={999} color="#0b6e4f" />}
        </button>
        {groups.map(([plat, list]) => {
          const ids = list.map((p) => p.id);
          const on = ids.every((id) => sel.includes(id));
          const some = !on && ids.some((id) => sel.includes(id));
          return (
            <div key={plat} className="pk-page-group">
              <Checkbox checked={on} indeterminate={some} onChange={(e) => toggle(ids, e.target.checked)}>
                <span className="pk-page-plat"><PlatformLogo platform={plat} size={20} /> {platformStyle(plat).label}</span>
              </Checkbox>
              <span className="pk-dim">{list.length}</span>
              {list.map((p) => (
                <label key={p.id} className="pk-page-row">
                  <Checkbox checked={sel.includes(p.id)} onChange={(e) => toggle([p.id], e.target.checked)} />
                  {pageLogoSrc(p) ? (
                    <span className="pk-pf-logo" style={{ background: platformStyle(p.platform).tile }}>
                      <PageLogoImg src={pageLogoSrc(p)}>{([...p.name.trim()][0] ?? '?').toUpperCase()}</PageLogoImg>
                    </span>
                  ) : (
                    <ShopTag platform={p.platform} name={p.name} code={p.code} />
                  )}
                  <span className="pk-clip">{p.name}</span>
                  {(unread.get(p.id) ?? 0) > 0 && <Badge count={unread.get(p.id)} overflowCount={999} color="#0b6e4f" />}
                </label>
              ))}
            </div>
          );
        })}
      </div>
      <div className="pk-page-foot">
        <Button size="small" onClick={() => setSel(picked)}>Bỏ chọn</Button>
        <Button size="small" type="primary" disabled={sel.length === 0} onClick={() => onApply(sel)}>Xem {sel.length} gian</Button>
      </div>
    </div>
  );
}

/** Nút "Lọc gian" ở đầu cột danh sách. */
export function PageFilter() {
  const scope = usePageScope();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // GET /api/pages trả gian trong phạm vi người xem, nhóm theo nền tảng
  const pagesRes = useApi<{ groups: { platform: string; pages: PageLite[] }[] }>('/pages');
  const sumRes = useApi<{ by_page: { page_id: number; unread: number }[] }>('/inbox/summary');
  const pages = useMemo(() => {
    const list = (pagesRes.data?.groups ?? []).flatMap((g) => g.pages);
    return list.map((p) => ({ id: Number(p.id), name: p.name, platform: p.platform, code: p.code ?? null, avatar_url: p.avatar_url ?? null }));
  }, [pagesRes.data]);
  const unread = useMemo(() => new Map((sumRes.data?.by_page ?? []).map((r) => [Number(r.page_id), r.unread])), [sumRes.data]);
  const apply = (ids: number[]): void => {
    setOpen(false);
    navigate(ids.length === 1 ? `/p/${ids[0]}` : `/p/multi?ids=${[...ids].sort((a, b) => a - b).join(',')}`);
  };
  const label = scope.ids.length === pages.length && pages.length > 1 ? 'Tất cả gian' : scope.ids.length > 1 ? `${scope.ids.length} gian` : pages.find((p) => p.id === scope.ids[0])?.code ?? 'Gian';
  return (
    <Popover
      trigger="click" placement="bottomLeft" arrow={false} open={open} onOpenChange={setOpen} destroyOnHidden
      content={pages.length ? <PagePicker pages={pages} unread={unread} picked={scope.ids} onApply={apply} /> : <span className="pk-dim">Chưa có gian nào.</span>}
    >
      {/* Chỉ biểu tượng 32px để ô tìm và 6 chấm thẻ vẫn vừa cột 399px; gian đang xem hiện khi rê chuột */}
      <button type="button" className={`pk-pagebtn${scope.merged ? ' on' : ''}`} aria-label={`Lọc theo gian và nền tảng (đang xem: ${label})`} title={`Lọc theo gian và nền tảng · đang xem: ${label}`}>
        <Storefront size={18} weight="fill" />
      </button>
    </Popover>
  );
}
