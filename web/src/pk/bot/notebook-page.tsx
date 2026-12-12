// Sổ tay: nội dung bot học theo từng bot. Cột trái là Chờ duyệt và các mục xếp theo thứ tự bot đọc (kèm số dòng),
// bên phải là mục đang mở hoặc kết quả tìm trên cả sổ tay, cuộn trong khung cao bằng màn hình. Thử bot có trang riêng ở menu Bot.
import { Button, Input, Select } from 'antd';
import { DownloadSimple, Info, Lock, MagnifyingGlass, Plus, UploadSimple } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { errMsg, useApi } from '../../api';
import { atLeast, useUser } from '../../auth';
import type { Bot, KbItem, KbSection, Suggestion } from '../../types';
import { BotHead, EmptyPanel, LoadState, Panel, useNotify } from './bot-kit';
import { downloadNotebook, ImportModal, readMdFiles, type ImportRow } from './notebook-extras';
import { ItemEditor, type EditTarget } from './notebook-item-editor';
import { matchesQuery, SECTION_ORDER, templateUse } from './notebook-md';
import { ItemRows } from './notebook-rows';
import { SECTION_GROUPS, SECTION_INFO } from './notebook-sections';
import { SuggestionList } from './notebook-suggestions';
import './notebook.css';

type Tab = 'pending' | KbSection;

export function NotebookPage() {
  const toast = useNotify();
  // Chăm sóc khách chỉ đọc sổ tay; sửa, duyệt đề xuất và thử bot từ Trưởng nhóm CS trở lên. Mục Quản trị chỉ Quản trị sửa.
  const user = useUser();
  const canEdit = atLeast(user, 'lead');
  const isAdmin = atLeast(user, 'admin');
  const bots = useApi<{ bots: Bot[] }>('/bots');
  const [botId, setBotId] = useState<number | null>(null);
  const [picked, setPicked] = useState<Tab | null>(null);
  const [query, setQuery] = useState('');
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [importRows, setImportRows] = useState<ImportRow[] | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (botId === null && bots.data?.bots[0]) setBotId(Number(bots.data.bots[0].id));
  }, [bots.data, botId]);

  const suggestions = useApi<{ suggestions: Suggestion[] }>(botId && canEdit ? `/kb/suggestions?bot_id=${botId}&status=pending` : null);
  // Mọi dòng của bot (mọi mục): đếm từng mục, tìm, nối [[tên dòng]], kiểm trùng tên và tải cả sổ tay về
  const all = useApi<{ items: KbItem[] }>(botId ? `/kb?bot_id=${botId}` : null);
  const allItems = useMemo(() => all.data?.items ?? [], [all.data]);
  const pending = suggestions.data?.suggestions ?? [];
  const q = query.trim();
  const hits = useMemo(() => (q ? allItems.filter((i) => matchesQuery(i, q)) : allItems), [allItems, q]);
  const count = (s: KbSection, list: KbItem[]): number => list.filter((i) => i.section === s && (q || i.status === 'active')).length;

  // Mục mở sẵn: có đề xuất chờ thì mở Chờ duyệt, không thì mục đầu tiên đã có nội dung
  const tab: Tab = picked ?? (canEdit && pending.length ? 'pending' : (SECTION_ORDER.find((s) => allItems.some((i) => i.section === s)) ?? 'mission'));
  const canEditSection = (s: KbSection): boolean => (s === 'admin' ? isAdmin : canEdit);

  const refresh = (): void => {
    suggestions.reload();
    all.reload();
  };
  const pick = (t: Tab): void => {
    setPicked(t);
    setQuery('');
  };
  const changeBot = (id: number): void => {
    setBotId(id);
    setPicked(null);
    setQuery('');
  };
  /** Mở một dòng (từ danh sách, kết quả tìm hoặc liên kết [[...]]): mở hộp sửa nếu có quyền với mục đó. */
  const openItem = (it: KbItem): void => {
    if (canEditSection(it.section)) setEdit({ item: it, section: it.section });
  };
  const filesChosen = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    try {
      // File không ghi mục thì mặc định vào mục đang mở (Chờ duyệt thì vào Chính sách), sửa được trước khi thêm
      setImportRows(await readMdFiles(files, tab === 'pending' || !canEditSection(tab) ? 'policy' : tab, isAdmin));
    } catch (err) {
      toast(`Không đọc được file: ${errMsg(err)}`, 'error');
    }
  };

  const download = (): void => {
    const name = bots.data?.bots.find((b) => Number(b.id) === botId)?.name ?? 'bot';
    const n = downloadNotebook(name, allItems);
    toast(`Đã tải ${n} dòng sổ tay về dạng .md`);
  };

  if (bots.loading || bots.error) {
    return (
      <>
        <BotHead title="Sổ tay" />
        <LoadState loading={bots.loading} error={bots.error} onRetry={bots.reload}>{null}</LoadState>
      </>
    );
  }
  if (!bots.data?.bots.length) {
    return (
      <>
        <BotHead title="Sổ tay" />
        <EmptyPanel title="Chưa có bot nào" text="Quản trị tạo bot trong Cài đặt bot, mục Bot và nguồn giá, rồi quay lại viết sổ tay." />
      </>
    );
  }

  const newSection: KbSection = tab === 'pending' || !canEditSection(tab) ? 'policy' : tab;

  return (
    <>
      <BotHead
        title="Sổ tay"
        extra={
          <span className="pk-bot-head-tools">
            <Select style={{ width: 220 }} aria-label="Chọn bot" value={botId ?? undefined} onChange={(v) => changeBot(Number(v))} options={bots.data.bots.map((b) => ({ value: Number(b.id), label: b.name }))} />
            {canEdit && <Button icon={<UploadSimple size={16} />} onClick={() => fileInput.current?.click()}>Tải lên file .md</Button>}
            <Button icon={<DownloadSimple size={16} />} disabled={!allItems.length} title="Mỗi dòng một file .md, kèm mục lục, gói trong một tệp .zip" onClick={download}>Tải sổ tay về</Button>
            {canEdit && (
              <Button type="primary" icon={<Plus size={16} />} onClick={() => setEdit({ item: null, section: newSection })}>Thêm dòng</Button>
            )}
          </span>
        }
      />
      <input ref={fileInput} type="file" hidden multiple accept=".md,.markdown,.txt,text/markdown,text/plain" onChange={(e) => void filesChosen(e)} aria-hidden tabIndex={-1} />

      <div className="pk-nb">
        <nav className="pk-nb-rail" aria-label="Mục sổ tay">
          <Input
            className="pk-nb-search"
            allowClear
            prefix={<MagnifyingGlass size={16} className="pk-bot-muted" />}
            placeholder="Tìm trong sổ tay"
            aria-label="Tìm trong sổ tay"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {canEdit && (
            <button type="button" className={`pk-nb-rail-item pending${tab === 'pending' && !q ? ' on' : ''}`} aria-current={tab === 'pending' && !q ? 'true' : undefined} onClick={() => pick('pending')}>
              <span className="pk-nb-rail-name">Chờ duyệt</span>
              <span className={`pk-nb-count${pending.length ? ' is-hot' : ''}`}>{suggestions.loading && !suggestions.data ? '…' : pending.length}</span>
            </button>
          )}
          <div className="pk-nb-rail-note">{q ? 'Số dòng khớp ở từng mục' : 'Xếp theo thứ tự bot đọc'}</div>
          {SECTION_GROUPS.map((g) => (
            <div key={g.label} className="pk-nb-rail-group">
              <div className="pk-nb-rail-label">{g.label}</div>
              {g.sections.map((s) => {
                const on = tab === s && !q;
                const n = count(s, hits);
                return (
                  <button key={s} type="button" className={`pk-nb-rail-item${on ? ' on' : ''}${q && !n ? ' dim' : ''}`} aria-current={on ? 'true' : undefined} onClick={() => pick(s)}>
                    <span className="pk-nb-rail-name">{SECTION_INFO[s].label}</span>
                    {s === 'admin' && !isAdmin && <Lock size={12} aria-label="Chỉ Quản trị sửa" />}
                    <span className="pk-nb-count">{all.data ? n : '…'}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="pk-nb-main">
          {q ? (
            <SearchResults q={q} hits={hits} all={allItems} loading={all.loading && !all.data} onOpen={openItem} canOpen={canEditSection} onClear={() => setQuery('')} />
          ) : tab === 'pending' ? (
            <LoadState loading={suggestions.loading && !suggestions.data} error={suggestions.error} onRetry={suggestions.reload}>
              <SectionHead title="Chờ duyệt" what="Đề xuất sửa hoặc thêm dòng sổ tay, chưa vào bot cho tới khi được duyệt." use="Duyệt thì bot dùng trong vòng 1 phút. Sửa rồi duyệt để chỉnh câu chữ trước. Bỏ thì đề xuất không vào sổ tay." />
              <SuggestionList suggestions={pending} onEdit={(s) => setEdit({ item: null, section: s.section as KbSection, suggestion: s })} onDone={refresh} />
            </LoadState>
          ) : (
            <SectionView section={tab} items={allItems.filter((i) => i.section === tab)} all={allItems} loading={all.loading && !all.data} error={all.error} onRetry={all.reload} canEdit={canEditSection(tab)} onOpen={openItem} onAdd={() => setEdit({ item: null, section: tab })} />
          )}
        </div>

      </div>

      {edit && botId && (
        <ItemEditor
          key={edit.item?.id ?? `new-${edit.section}-${edit.suggestion?.id ?? ''}`}
          botId={botId}
          target={edit}
          all={allItems}
          allowAdmin={isAdmin}
          onOpen={openItem}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            refresh();
          }}
        />
      )}
      {importRows && botId && (
        <ImportModal
          botId={botId}
          rows={importRows}
          items={allItems}
          allowAdmin={isAdmin}
          onClose={() => {
            setImportRows(null);
            refresh();
          }}
          onDone={() => {
            setImportRows(null);
            refresh();
          }}
        />
      )}
    </>
  );
}

function SectionHead({ title, what, use, extra, children }: { title: string; what: string; use: string; extra?: ReactNode; children?: ReactNode }) {
  return (
    <section className="pk-nb-head">
      <div className="pk-nb-head-top">
        <div>
          <h3>{title}</h3>
          <p className="pk-bot-sub">{what}</p>
        </div>
        {extra}
      </div>
      <p className="pk-nb-use">
        <Info size={16} />
        <span>{use}</span>
      </p>
      {children}
    </section>
  );
}

function SectionView({ section, items, all, loading, error, onRetry, canEdit, onOpen, onAdd }: { section: KbSection; items: KbItem[]; all: KbItem[]; loading: boolean; error: string | null; onRetry: () => void; canEdit: boolean; onOpen: (it: KbItem) => void; onAdd: () => void }) {
  const info = SECTION_INFO[section];
  const active = items.filter((i) => i.status === 'active');
  const off = items.length - active.length;
  const auto = section === 'template' ? active.filter((i) => templateUse(i) === 'verbatim').length : 0;
  const summary = [`${active.length} dòng đang dùng`, off ? `${off} dòng đã ngưng` : '', section === 'template' && active.length ? `${auto} dòng tự gửi nguyên văn, ${active.length - auto} dòng chỉ tham khảo` : ''].filter(Boolean).join(' · ');
  const extra = !canEdit && section === 'admin' ? <span className="pk-nb-chip is-off"><Lock size={12} /> Chỉ Quản trị sửa</span> : null;
  return (
    <>
      <SectionHead title={info.label} what={info.what} use={info.use} extra={extra}>
        {!loading && !error && <p className="pk-nb-summary">{summary}</p>}
      </SectionHead>
      <LoadState loading={loading} error={error} onRetry={onRetry}>
        {items.length === 0 ? (
          <EmptyPanel title="Chưa có dòng nào" text={canEdit ? 'Viết nội dung đầu tiên cho mục này.' : 'Mục này chưa có nội dung.'} action={canEdit ? <Button type="primary" icon={<Plus size={16} />} onClick={onAdd}>Thêm dòng đầu tiên</Button> : undefined} />
        ) : (
          <Panel flush>
            <ItemRows items={items} all={all} onOpen={canEdit ? onOpen : null} />
          </Panel>
        )}
      </LoadState>
    </>
  );
}

function SearchResults({ q, hits, all, loading, onOpen, canOpen, onClear }: { q: string; hits: KbItem[]; all: KbItem[]; loading: boolean; onOpen: (it: KbItem) => void; canOpen: (s: KbSection) => boolean; onClear: () => void }) {
  if (loading) return <LoadState loading error={null} onRetry={() => undefined}>{null}</LoadState>;
  if (!hits.length) {
    return <EmptyPanel title={`Không thấy dòng nào có "${q}"`} text="Thử từ ngắn hơn hoặc bỏ dấu. Ô tìm xem cả tên dòng, nội dung và từ khoá ở mọi mục." action={<Button onClick={onClear}>Xoá ô tìm</Button>} />;
  }
  return (
    <>
      <p className="pk-nb-summary">
        {hits.length} dòng có "{q}" trong {new Set(hits.map((h) => h.section)).size} mục
      </p>
      {SECTION_ORDER.filter((s) => hits.some((h) => h.section === s)).map((s) => {
        const list = hits.filter((h) => h.section === s);
        return (
          <Panel key={s} flush title={<span className="pk-nb-result-title">{SECTION_INFO[s].label}<span className="pk-nb-count">{list.length}</span></span>}>
            <ItemRows items={list} all={all} onOpen={canOpen(s) ? onOpen : null} />
          </Panel>
        );
      })}
    </>
  );
}
