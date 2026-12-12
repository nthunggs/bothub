// Phần Markdown của Sổ tay: tải lên file .md, tải cả sổ tay về, và hiển thị liên kết [[tên dòng]] giữa các dòng.
import { Button, Input, Modal, Select, Table } from 'antd';
import { ArrowBendUpLeft, LinkSimple, Warning } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg } from '../../api';
import type { KbItem, KbSection } from '../../types';
import { useNotify } from './bot-kit';
import { backlinks, MAX_BODY, MAX_TITLE, notebookFiles, parseMdFile, resolveLink, SECTION_LABELS, SECTION_ORDER, splitWiki, wikiTargets, fileSlug } from './notebook-md';
import { zipStore } from './zip-store';

/** Lựa chọn mục cho hộp thêm dòng và tải file, theo thứ tự bot đọc; mục Quản trị chỉ hiện với Quản trị. */
export const sectionOptions = (allowAdmin: boolean) => SECTION_ORDER.filter((s) => allowAdmin || s !== 'admin').map((s) => ({ value: s, label: SECTION_LABELS[s] }));
export const WIKI_HINT = 'Viết bằng Markdown. Gõ [[tên dòng khác]] để nối sang dòng đó.';

/** Nội dung một dòng, liên kết [[...]] tô màu (đỏ nếu chưa có dòng đích). Không bấm được vì thường nằm trong nút mở dòng. */
export function WikiText({ body, items }: { body: string; items: KbItem[] }) {
  return (
    <>
      {splitWiki(body).map((s, i) =>
        s.target ? (
          <span key={i} className={`pk-bot-wiki${resolveLink(s.target, items) ? '' : ' broken'}`}>{s.text}</span>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

/** Dưới ô nội dung của hộp sửa: các dòng được nối tới (bấm để mở), liên kết hỏng, và các dòng khác nhắc tới dòng này. */
export function LinkPanel({ item, body, items, onOpen }: { item: KbItem | null; body: string; items: KbItem[]; onOpen: (it: KbItem) => void }) {
  const targets = wikiTargets(body);
  const back = item ? backlinks(item, items) : [];
  if (!targets.length && !back.length) return null;
  return (
    <div className="pk-bot-links">
      {targets.length > 0 && (
        <div>
          <span className="pk-bot-links-label"><LinkSimple size={14} /> Nối tới</span>
          {targets.map((t) => {
            const hit = resolveLink(t, items);
            return hit ? (
              <button key={t} type="button" className="pk-bot-wiki chip" title={`Mở dòng "${hit.title}" (${SECTION_LABELS[hit.section] ?? hit.section})`} onClick={() => onOpen(hit)}>{hit.title}</button>
            ) : (
              <span key={t} className="pk-bot-wiki chip broken" title="Chưa có dòng nào tên này. Thêm dòng đó hoặc sửa lại tên trong ngoặc."><Warning size={12} /> {t}</span>
            );
          })}
        </div>
      )}
      {back.length > 0 && (
        <div>
          <span className="pk-bot-links-label"><ArrowBendUpLeft size={14} /> Được nhắc ở</span>
          {back.map((b) => (
            <button key={b.id} type="button" className="pk-bot-wiki chip" title={`Mở dòng "${b.title}"`} onClick={() => onOpen(b)}>{b.title}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export interface ImportRow {
  file: string;
  title: string;
  body: string;
  keywords: string[];
  section: KbSection;
  /** Mục lấy từ phần đầu file (muc: ...) hay do người tải chọn */
  fromFile: boolean;
  error: string | null;
}

/** Đọc các file người dùng chọn thành các dòng chờ thêm; file rỗng hoặc quá dài bị đánh dấu lỗi và không thêm. */
export async function readMdFiles(files: File[], fallback: KbSection, allowAdmin: boolean): Promise<ImportRow[]> {
  const rows: ImportRow[] = [];
  for (const f of files.slice(0, 100)) {
    const p = parseMdFile(f.name, await f.text());
    const error = p.section === 'admin' && !allowAdmin ? 'File ghi mục Quản trị, chỉ Quản trị tải lên được' : !p.body ? 'File không có nội dung' : p.body.length > MAX_BODY ? `Nội dung dài ${p.body.length.toLocaleString('vi-VN')} ký tự, tối đa ${MAX_BODY.toLocaleString('vi-VN')}. Tách thành nhiều file.` : null;
    rows.push({ file: f.name, title: p.title, body: p.body, keywords: p.keywords, section: p.section ?? fallback, fromFile: p.section !== null, error });
  }
  return rows;
}

/** Xem trước các file .md vừa chọn: sửa tên dòng, chọn mục cho từng file rồi thêm vào sổ tay. */
export function ImportModal({ botId, rows: initial, items, allowAdmin, onClose, onDone }: { botId: number; rows: ImportRow[]; items: KbItem[]; allowAdmin: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useNotify();
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const ok = rows.filter((r) => !r.error && r.title.trim());
  const patch = (file: string, p: Partial<ImportRow>): void => setRows(rows.map((r) => (r.file === file ? { ...r, ...p } : r)));
  const run = async (): Promise<void> => {
    setBusy(true);
    const errs: Record<string, string> = {};
    let added = 0;
    for (const r of ok) {
      try {
        await api('/kb', { method: 'POST', body: { bot_id: botId, section: r.section, title: r.title.trim(), body: r.body, keywords: r.keywords, source_note: `Tải lên từ file ${r.file}`.slice(0, 300) } });
        added++;
      } catch (e) {
        errs[r.file] = errMsg(e);
      }
    }
    setBusy(false);
    setFailed(errs);
    if (added) toast(`Đã thêm ${added} dòng từ file .md, bot dùng trong vòng 1 phút`);
    if (!Object.keys(errs).length) onDone();
    else {
      // Giữ lại các file lỗi để sửa và thử lại; các file đã thêm bỏ khỏi danh sách
      setRows(rows.filter((r) => r.error || errs[r.file]));
      toast(`${Object.keys(errs).length} file chưa thêm được, xem lý do trong bảng`, 'error');
    }
  };
  return (
    <Modal
      open
      centered
      width={860}
      className="pk-bot-modal"
      title={`Tải lên file .md (${rows.length} file)`}
      onCancel={busy ? undefined : onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Huỷ</Button>
          <Button type="primary" loading={busy} disabled={!ok.length} onClick={() => void run()}>Thêm {ok.length} dòng vào sổ tay</Button>
        </>
      }
    >
      <p className="pk-bot-sub" style={{ marginTop: 0 }}>
        Mỗi file thành một dòng sổ tay. Tên dòng lấy từ dòng <code># tiêu đề</code> đầu tiên hoặc tên file; mục lấy từ phần đầu file nếu có (<code>muc: Chính sách</code>), không thì chọn ở cột Mục.
      </p>
      <Table<ImportRow>
        size="small"
        rowKey="file"
        pagination={false}
        scroll={{ y: 360 }}
        dataSource={rows}
        columns={[
          { title: 'File', dataIndex: 'file', width: 170, render: (v: string) => <span className="pk-clip" title={v}>{v}</span> },
          {
            title: 'Tên dòng',
            key: 'title',
            render: (_: unknown, r) => (
              <>
                <Input size="small" value={r.title} maxLength={MAX_TITLE} disabled={!!r.error || busy} onChange={(e) => patch(r.file, { title: e.target.value })} />
                {!r.error && resolveLink(r.title, items.filter((i) => i.section === r.section)) && <small className="pk-bot-warn">Mục này đã có dòng cùng tên, sẽ thêm một dòng nữa</small>}
              </>
            ),
          },
          {
            title: 'Mục',
            key: 'section',
            width: 200,
            render: (_: unknown, r) => <Select size="small" style={{ width: '100%' }} value={r.section} disabled={!!r.error || busy} options={sectionOptions(allowAdmin)} onChange={(v) => patch(r.file, { section: v, fromFile: false })} />,
          },
          {
            title: 'Ghi chú',
            key: 'note',
            width: 230,
            render: (_: unknown, r) =>
              r.error || failed[r.file] ? (
                <span className="pk-bot-bad">{r.error ?? failed[r.file]}</span>
              ) : (
                <small className="pk-bot-muted">
                  {r.body.length.toLocaleString('vi-VN')} ký tự{r.fromFile ? ' · mục theo file' : ''}{wikiTargets(r.body).length ? ` · ${wikiTargets(r.body).length} liên kết` : ''}
                </small>
              ),
          },
        ]}
      />
    </Modal>
  );
}

/** Tải cả sổ tay của bot về một tệp .zip gồm các file .md (mỗi dòng một file, kèm README.md là mục lục). Trả số dòng đã gói. */
export function downloadNotebook(botName: string, items: KbItem[], now = new Date()): number {
  const enc = new TextEncoder();
  const files = notebookFiles(botName, items);
  const zip = zipStore(files.map((f) => ({ path: f.path, data: enc.encode(f.content) })), now);
  const day = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const url = URL.createObjectURL(new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `so-tay-${fileSlug(botName)}-${day}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return files.length - 1;
}
