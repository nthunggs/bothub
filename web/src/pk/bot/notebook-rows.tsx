// Danh sách dòng sổ tay của một mục: tên, nội dung rút gọn, từ khoá (câu mẫu: tự gửi hay chỉ tham khảo; câu cấm: cụm bị chặn), bản và ngày sửa.
import { fmtDateTime } from '../../lib';
import type { KbItem } from '../../types';
import { WikiText } from './notebook-extras';
import { TEMPLATE_MIN_KEYWORDS, templateUse } from './notebook-md';

const USE_TAG = {
  verbatim: { cls: 'is-auto', text: 'Tự gửi nguyên văn' },
  few: { cls: 'is-warn', text: `Cần ${TEMPLATE_MIN_KEYWORDS} từ khoá để tự gửi` },
  reference: { cls: '', text: 'Chỉ tham khảo' },
} as const;

function Keywords({ item }: { item: KbItem }) {
  const banned = item.section === 'banned';
  // Câu cấm không có cụm nào thì bot chặn đúng tên dòng: hiện rõ để người đọc biết
  const words = banned && !item.keywords.length ? [item.title] : item.keywords;
  if (!words.length) return null;
  return (
    <span className="pk-nb-kws">
      <span className="pk-nb-kws-label">{banned ? 'Chặn:' : 'Từ khoá:'}</span>
      {words.map((k) => (
        <span key={k} className={`pk-nb-kw${banned ? ' is-banned' : ''}`}>{k}</span>
      ))}
    </span>
  );
}

function RowBody({ item, all, full }: { item: KbItem; all: KbItem[]; full: boolean }) {
  const use = item.section === 'template' ? USE_TAG[templateUse(item)] : null;
  return (
    <>
      <span className="pk-nb-row-top">
        <strong>{item.title}</strong>
        {use && <span className={`pk-nb-chip ${use.cls}`}>{use.text}</span>}
        {item.status === 'disabled' && <span className="pk-nb-chip is-off">Đã ngưng</span>}
      </span>
      <span className={full ? 'pk-bot-pre pk-nb-row-text' : 'pk-bot-kb-body'}>
        <WikiText body={item.body} items={all} />
      </span>
      <Keywords item={item} />
      <small className="pk-bot-muted">
        Bản {item.version} · sửa {fmtDateTime(item.updated_at)}
        {item.source_note ? ` · Nguồn: ${item.source_note}` : ''}
      </small>
    </>
  );
}

/** Dòng đang dùng trước, dòng đã ngưng gom xuống dưới có nhãn riêng. Người chỉ đọc thấy nội dung đầy đủ, không bấm mở. */
export function ItemRows({ items, all, onOpen }: { items: KbItem[]; all: KbItem[]; onOpen: ((it: KbItem) => void) | null }) {
  const active = items.filter((i) => i.status === 'active');
  const off = items.filter((i) => i.status !== 'active');
  const row = (it: KbItem) =>
    onOpen ? (
      <button key={it.id} type="button" className={`pk-bot-row pk-nb-row${it.status === 'disabled' ? ' off' : ''}`} onClick={() => onOpen(it)}>
        <span className="pk-bot-row-main"><RowBody item={it} all={all} full={false} /></span>
      </button>
    ) : (
      <div key={it.id} className={`pk-bot-row pk-nb-row${it.status === 'disabled' ? ' off' : ''}`}>
        <span className="pk-bot-row-main"><RowBody item={it} all={all} full /></span>
      </div>
    );
  return (
    <div className="pk-bot-rows">
      {active.map(row)}
      {off.length > 0 && (
        <div className="pk-nb-rows-divider">
          Đã ngưng dùng · {off.length} dòng, bot không đọc{onOpen ? '. Mở dòng để dùng lại.' : '.'}
        </div>
      )}
      {off.map(row)}
    </div>
  );
}
