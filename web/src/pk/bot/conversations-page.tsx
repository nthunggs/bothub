// Hội thoại bot: các lượt bot xử lý. Bố cục ba cột như hộp thư: nhóm lượt bên trái, danh sách giữa, chi tiết một lượt bên phải.
import { Button, Input, Segmented, Select } from 'antd';
import { ArrowClockwise, NotePencil, PaperPlaneTilt, PencilSimpleLine, Prohibit, Tray, UserSwitch, WarningCircle, XCircle, FastForward } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { fmtDateTime, fmtNum, SOURCE_LABEL } from '../../lib';
import type { PagesResponse, TurnListItem } from '../../types';
import { BotHead, EmptyPanel, LoadState } from './bot-kit';
import { OutcomeTag, StaffTag, TurnDetailPane } from './conversations-detail';
import './conversations.css';

export { OutcomeTag } from './conversations-detail';

type ViewKey = 'all' | 'handoff' | 'blocked' | 'error' | 'edited' | 'discarded' | 'drafted' | 'sent' | 'skipped';
type Counts = Partial<Record<ViewKey, number>>;

interface View {
  key: ViewKey;
  label: string;
  icon: ReactNode;
  /** Câu giải thích ngắn hiện trên đầu danh sách */
  hint: string;
  status?: string;
  staff?: string;
  /** Nhóm cần người xem: số lớn hơn 0 thì tô màu nhắc */
  attention?: boolean;
}

const VIEWS: View[] = [
  { key: 'all', label: 'Tất cả lượt', icon: <Tray size={16} />, hint: 'Mọi lượt bot đã xử lý, mới nhất ở trên.' },
  { key: 'handoff', label: 'Chuyển người', icon: <UserSwitch size={16} />, hint: 'Bot nhường cho nhân viên. Xem xong có thể trả hội thoại cho bot.', status: 'handoff', attention: true },
  { key: 'blocked', label: 'Bị chặn', icon: <Prohibit size={16} />, hint: 'Bot soạn xong nhưng câu bị giữ lại, không gửi cho khách. Xem lý do bên phải.', status: 'blocked', attention: true },
  { key: 'error', label: 'Lỗi', icon: <WarningCircle size={16} />, hint: 'Bot không xử lý được tin này.', status: 'error', attention: true },
  { key: 'edited', label: 'Nhân viên sửa', icon: <PencilSimpleLine size={16} />, hint: 'Nhân viên sửa câu bot soạn trước khi gửi. Câu sửa tốt thì đưa vào sổ tay để bot học.', staff: 'edited' },
  { key: 'discarded', label: 'Nhân viên bỏ nháp', icon: <XCircle size={16} />, hint: 'Nhân viên không dùng câu bot soạn. Xem để biết bot sai ở đâu.', staff: 'discarded' },
  { key: 'drafted', label: 'Nháp', icon: <NotePencil size={16} />, hint: 'Bot soạn sẵn để nhân viên gửi.', status: 'drafted' },
  { key: 'sent', label: 'Đã gửi', icon: <PaperPlaneTilt size={16} />, hint: 'Bot tự gửi cho khách.', status: 'sent' },
  { key: 'skipped', label: 'Bỏ qua', icon: <FastForward size={16} />, hint: 'Bot không trả lời, ví dụ nhân viên đã nhắn trước.', status: 'skipped' },
];
const VIEW_GROUPS: { title?: string; keys: ViewKey[] }[] = [
  { keys: ['all'] },
  { title: 'Cần người xem', keys: ['handoff', 'blocked', 'error'] },
  { title: 'Để dạy bot', keys: ['edited', 'discarded'] },
  { title: 'Bot đã làm', keys: ['drafted', 'sent', 'skipped'] },
];
const viewOf = (k: string | null): View => VIEWS.find((v) => v.key === k) ?? VIEWS[0]!;

// Khoảng thời gian, ghi lên địa chỉ trang (?ngay=) để tải lại hay gửi link vẫn giữ
type RangeKey = 'hom-nay' | '7-ngay' | '30-ngay' | 'moi-luc';
const RANGES: { value: RangeKey; label: string; days: number | null }[] = [
  { value: 'hom-nay', label: 'Hôm nay', days: 0 },
  { value: '7-ngay', label: '7 ngày', days: 6 },
  { value: '30-ngay', label: '30 ngày', days: 29 },
  { value: 'moi-luc', label: 'Mọi lúc', days: null },
];
/** Đầu ngày (giờ máy) của ngày bắt đầu khoảng; null = không giới hạn. */
function rangeFrom(r: RangeKey): string | null {
  const days = RANGES.find((x) => x.value === r)?.days ?? null;
  if (days === null) return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

const SOURCES = [
  { value: '', label: 'Mọi nguồn tin' },
  { value: 'inbox', label: SOURCE_LABEL.inbox! },
  { value: 'comment', label: SOURCE_LABEL.comment! },
  { value: 'private_reply', label: SOURCE_LABEL.private_reply! },
];

function TurnRow({ t, on, onPick }: { t: TurnListItem; on: boolean; onPick: () => void }) {
  return (
    <li>
      <button type="button" className={`pk-turns-row${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} data-id={t.id} onClick={onPick}>
        <span className="pk-turns-row-top">
          <strong>{t.customer_name ?? 'Khách'}</strong>
          <time className="pk-bot-num">{fmtDateTime(t.created_at)}</time>
        </span>
        <span className="pk-turns-row-msg">{t.customer_message.trim() || <em>Tin không có chữ</em>}</span>
        <span className="pk-turns-row-bot">{t.draft_text ? `Bot: ${t.draft_text}` : (t.outcome_reason ?? 'Bot không soạn câu nào')}</span>
        <span className="pk-turns-row-foot">
          <OutcomeTag outcome={t.outcome} />
          <StaffTag action={t.staff_action} />
          <span className="pk-turns-row-page">
            {t.page_name} · {SOURCE_LABEL[t.source] ?? t.source}
          </span>
        </span>
      </button>
    </li>
  );
}

export function ConversationsPage() {
  const pages = useApi<PagesResponse>('/pages');
  // ?trang-thai=<nhóm> chọn sẵn nhóm lượt; ?luot=<id> mở sẵn một lượt (dán link cho người khác xem được)
  const [params, setParams] = useSearchParams();
  const view = viewOf(params.get('trang-thai'));
  const selectedId = Number(params.get('luot')) || null;
  // Từ Tổng quan bot (số trong ngày, link chỉ có ?trang-thai=) thì xem hôm nay cho khớp số; vào thẳng thì xem 7 ngày gần nhất
  const range: RangeKey = RANGES.find((x) => x.value === params.get('ngay'))?.value ?? (params.get('trang-thai') ? 'hom-nay' : '7-ngay');
  const [pageId, setPageId] = useState('');
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [qLive, setQLive] = useState('');
  const [items, setItems] = useState<TurnListItem[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Counts>({});
  const listRef = useRef<HTMLUListElement>(null);
  // Tải xong danh sách mới thì mở sẵn lượt đầu (khi vào trang không kèm lượt, hoặc vừa đổi bộ lọc, nhóm lượt)
  const pickFirst = useRef(!selectedId);
  // Số thứ tự lần tải: đổi bộ lọc nhanh thì bỏ kết quả của lần tải cũ về sau
  const loadSeq = useRef(0);

  useEffect(() => {
    const h = setTimeout(() => setQ(qLive.trim()), 350);
    return () => clearTimeout(h);
  }, [qLive]);

  const setParam = useCallback(
    (patch: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v) next.set(k, v);
            else next.delete(k);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const pick = useCallback((id: number | null) => setParam({ luot: id ? String(id) : null }), [setParam]);

  // Bộ lọc chung (không gồm nhóm lượt) cho cả danh sách và số đếm
  const filterQs = useMemo(() => {
    const qs = new URLSearchParams();
    if (pageId) qs.set('page_id', pageId);
    if (source) qs.set('source', source);
    if (q) qs.set('q', q);
    const from = rangeFrom(range);
    if (from) qs.set('from', from);
    return qs.toString();
  }, [pageId, source, q, range]);

  const loadCounts = useCallback(async (): Promise<void> => {
    try {
      const r = await api<{ counts: Counts }>(`/turns/counts${filterQs ? `?${filterQs}` : ''}`);
      setCounts(r.counts);
    } catch {
      setCounts({}); // số đếm chỉ để nhắc; lỗi thì để trống, danh sách vẫn báo lỗi riêng
    }
  }, [filterQs]);

  const load = useCallback(
    async (after: number | null): Promise<void> => {
      const seq = ++loadSeq.current;
      setLoading(true);
      setError(null);
      const qs = new URLSearchParams(filterQs);
      qs.set('limit', '30');
      if (view.status) qs.set('status', view.status);
      if (view.staff) qs.set('staff', view.staff);
      if (after) qs.set('cursor', String(after));
      try {
        const r = await api<{ items: TurnListItem[]; next_cursor: number | null }>(`/turns?${qs.toString()}`);
        if (seq !== loadSeq.current) return;
        setItems((prev) => (after ? [...prev, ...r.items] : r.items));
        setCursor(r.next_cursor);
        if (!after && pickFirst.current) {
          pickFirst.current = false;
          pick(r.items[0]?.id ?? null);
        }
      } catch (e) {
        if (seq === loadSeq.current) setError(errMsg(e));
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [filterQs, view.status, view.staff, pick],
  );

  useEffect(() => {
    void load(null);
  }, [load]);
  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  const refresh = (): void => {
    void load(null);
    void loadCounts();
  };
  const chooseView = (k: ViewKey): void => {
    pickFirst.current = true;
    setParam({ 'trang-thai': k === 'all' ? null : k, ngay: range, luot: null });
  };
  // Đổi bộ lọc thì danh sách mới sẽ mở lượt đầu
  const filterChange =
    <T,>(set: (v: T) => void) =>
    (v: T): void => {
      pickFirst.current = true;
      set(v);
    };

  // Mũi tên lên/xuống trong danh sách: chuyển sang lượt trên/dưới
  const onListKey = (e: KeyboardEvent<HTMLUListElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = items.findIndex((t) => t.id === selectedId);
    const next = items[Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    pick(next.id);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus();
  };

  const allPages = pages.data?.groups.flatMap((g) => g.pages) ?? [];
  const filtered = !!(pageId || source || q);

  return (
    <div className="pk-turns-page">
      <BotHead
        title="Hội thoại bot"
        extra={
          <Button icon={<ArrowClockwise size={16} />} onClick={refresh} disabled={loading}>
            Làm mới
          </Button>
        }
      />
      <div className="pk-turns-filters">
        <Segmented aria-label="Khoảng thời gian" value={range} onChange={(v) => filterChange((r: RangeKey) => setParam({ ngay: r }))(v as RangeKey)} options={RANGES.map(({ value, label }) => ({ value, label }))} />
        <Select
          className="pk-turns-select"
          aria-label="Lọc theo page"
          showSearch
          optionFilterProp="label"
          value={pageId}
          onChange={filterChange(setPageId)}
          options={[{ value: '', label: 'Mọi page' }, ...allPages.map((p) => ({ value: String(p.id), label: p.name }))]}
        />
        <Select className="pk-turns-select narrow" aria-label="Lọc theo nguồn tin" value={source} onChange={filterChange(setSource)} options={SOURCES} />
        <Input.Search
          className="pk-turns-search"
          allowClear
          placeholder="Tìm trong tin khách và câu trả lời"
          aria-label="Tìm hội thoại"
          value={qLive}
          onChange={(e) => {
            pickFirst.current = true;
            setQLive(e.target.value);
          }}
          onSearch={(v) => {
            pickFirst.current = true;
            setQ(v.trim());
          }}
        />
      </div>

      <div className="pk-turns">
        <nav className="pk-turns-rail" aria-label="Nhóm lượt">
          {VIEW_GROUPS.map((g, gi) => (
            <div key={gi} className="pk-turns-rail-group">
              {g.title && <div className="pk-turns-rail-label">{g.title}</div>}
              {g.keys.map((k) => {
                const v = viewOf(k);
                const n = counts[k];
                const on = view.key === k;
                return (
                  <button key={k} type="button" className={`pk-turns-rail-item${on ? ' on' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => chooseView(k)}>
                    {v.icon}
                    <span className="pk-turns-rail-name">{v.label}</span>
                    {n != null && <span className={`pk-turns-count${v.attention && n > 0 ? ' is-attention' : ''}`}>{fmtNum(n)}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <section className="pk-turns-list" aria-label={`Danh sách lượt: ${view.label}`}>
          <header className="pk-turns-list-head">
            <strong>{view.label}</strong>
            <p>{view.hint}</p>
          </header>
          {error ? (
            <div className="pk-turns-pad">
              <LoadState loading={false} error={error} onRetry={() => void load(null)}>
                {null}
              </LoadState>
            </div>
          ) : items.length === 0 && loading ? (
            <p className="pk-turns-pad pk-bot-muted">Đang tải…</p>
          ) : items.length === 0 ? (
            <div className="pk-turns-empty">
              <strong>Không có lượt nào</strong>
              <p>
                {filtered || range !== 'moi-luc'
                  ? 'Không có lượt khớp bộ lọc. Thử chọn khoảng thời gian dài hơn hoặc bỏ bớt bộ lọc.'
                  : 'Khi page đang ở chế độ Nháp hoặc Tự gửi, các lượt bot xử lý sẽ hiện ở đây.'}
              </p>
            </div>
          ) : (
            <>
              <ul ref={listRef} className="pk-turns-rows" onKeyDown={onListKey}>
                {items.map((t) => (
                  <TurnRow key={t.id} t={t} on={t.id === selectedId} onPick={() => pick(t.id)} />
                ))}
              </ul>
              {cursor && (
                <div className="pk-bot-more">
                  <Button loading={loading} onClick={() => void load(cursor)}>
                    Xem thêm
                  </Button>
                </div>
              )}
            </>
          )}
        </section>

        <div className="pk-turns-side">
          {selectedId ? (
            <TurnDetailPane key={selectedId} id={selectedId} onChanged={refresh} />
          ) : (
            <EmptyPanel title="Chưa chọn lượt nào" text="Chọn một lượt ở danh sách để xem khách hỏi gì, bot soạn gì và nhân viên gửi gì." />
          )}
        </div>
      </div>
    </div>
  );
}
