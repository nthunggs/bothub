// Hộp thêm, sửa một dòng sổ tay (hoặc sửa đề xuất rồi duyệt): chọn mục khi thêm mới, từ khoá theo từng mục, nối [[tên dòng]], lịch sử sửa.
import { Alert, Button, Input, Modal, Select, Tabs } from 'antd';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { fmtDateTime } from '../../lib';
import type { KbItem, KbSection, Suggestion } from '../../types';
import { Field, LoadState, useNotify } from './bot-kit';
import { LinkPanel, sectionOptions, WIKI_HINT } from './notebook-extras';
import { MAX_BODY, MAX_TITLE, resolveLink, SECTION_LABELS, TEMPLATE_MIN_KEYWORDS } from './notebook-md';
import { SECTION_INFO } from './notebook-sections';

export interface EditTarget {
  item: KbItem | null;
  section: KbSection;
  suggestion?: Suggestion;
}

interface HistoryRow {
  version: number;
  title: string;
  body: string;
  change_note: string | null;
  changed_at: string;
  changed_by: string | null;
}

/** Giới hạn của máy chủ cho từ khoá */
const MAX_KEYWORDS = 30;
const MAX_KEYWORD_LEN = 60;

export function ItemEditor({ botId, target, all, allowAdmin, onOpen, onClose, onSaved }: { botId: number; target: EditTarget; all: KbItem[]; allowAdmin: boolean; onOpen: (it: KbItem) => void; onClose: () => void; onSaved: () => void }) {
  const toast = useNotify();
  const { item, suggestion } = target;
  const [section, setSection] = useState<KbSection>(target.section);
  const [title, setTitle] = useState(item?.title ?? suggestion?.title ?? '');
  const [body, setBody] = useState(item?.body ?? suggestion?.body ?? '');
  const [keywords, setKeywords] = useState<string[]>(item?.keywords ?? []);
  const [source, setSource] = useState(item?.source_note ?? '');
  const [busy, setBusy] = useState(false);
  const history = useApi<{ history: HistoryRow[] }>(item ? `/kb/${item.id}/history` : null);
  const info = SECTION_INFO[section];

  const kwTooLong = keywords.find((k) => k.length > MAX_KEYWORD_LEN);
  const kwError = keywords.length > MAX_KEYWORDS ? `Tối đa ${MAX_KEYWORDS} từ khoá.` : kwTooLong ? `"${kwTooLong.slice(0, 20)}…" dài quá ${MAX_KEYWORD_LEN} ký tự.` : null;
  const dup = title.trim() ? resolveLink(title, all.filter((i) => i.section === section && i.id !== item?.id)) : null;

  const run = async (fn: () => Promise<unknown>, okText: string): Promise<void> => {
    setBusy(true);
    try {
      await fn();
      toast(okText);
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = (): Promise<void> => {
    if (suggestion) return run(() => api(`/kb/suggestions/${suggestion.id}/approve`, { method: 'POST', body: { title, body } }), 'Đã duyệt, bot dùng bản mới trong vòng 1 phút');
    const kw = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))];
    if (item) return run(() => api(`/kb/${item.id}`, { method: 'PATCH', body: { title, body, keywords: kw, source_note: source || null } }), 'Đã lưu, bot dùng bản mới trong vòng 1 phút');
    return run(() => api('/kb', { method: 'POST', body: { bot_id: botId, section, title, body, keywords: kw, source_note: source || null } }), `Đã thêm vào mục ${SECTION_LABELS[section]}, bot dùng trong vòng 1 phút`);
  };

  const toggle = (): Promise<void> => (item ? run(() => api(`/kb/${item.id}`, { method: 'PATCH', body: { status: item.status === 'active' ? 'disabled' : 'active' } }), item.status === 'active' ? 'Đã ngưng dòng này' : 'Đã dùng lại dòng này') : Promise.resolve());

  const form = (
    <>
      {!item && !suggestion ? (
        <Field label="Mục" hint={info.use}>
          <Select value={section} onChange={setSection} options={sectionOptions(allowAdmin)} />
        </Field>
      ) : (
        <p className="pk-nb-editor-use">
          <strong>{info.label}.</strong> {info.use}
        </p>
      )}
      <Field label={info.titleLabel}>
        <Input value={title} maxLength={MAX_TITLE} placeholder={info.titlePlaceholder} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </Field>
      {dup && <Alert className="pk-nb-editor-alert" type="warning" showIcon message={`Mục ${info.label} đã có dòng "${dup.title}". Lưu sẽ có hai dòng cùng tên; muốn sửa dòng cũ thì mở dòng đó.`} action={<Button size="small" onClick={() => onOpen(dup)}>Mở dòng đó</Button>} />}
      <Field label="Nội dung" hint={section === 'template' ? `${WIKI_HINT} Khi tự gửi, bot gửi đúng nguyên văn nội dung này.` : WIKI_HINT}>
        <Input.TextArea rows={7} value={body} maxLength={MAX_BODY} showCount onChange={(e) => setBody(e.target.value)} />
      </Field>
      <LinkPanel item={item} body={body} items={all} onOpen={onOpen} />
      {!suggestion && (
        <Field label={info.keywordLabel} hint={kwError ?? info.keywordHint}>
          <Select
            mode="tags"
            className={kwError ? 'pk-nb-kw-bad' : undefined}
            value={keywords}
            tokenSeparators={[',']}
            suffixIcon={null}
            notFoundContent={null}
            placeholder={section === 'banned' ? 'Ví dụ: chữa khỏi, cam kết 100%' : 'Ví dụ: giao hàng, ship'}
            onChange={(v: string[]) => setKeywords(v.map((k) => k.trim()).filter(Boolean))}
          />
        </Field>
      )}
      {!suggestion && section === 'template' && keywords.length > 0 && keywords.length < TEMPLATE_MIN_KEYWORDS && (
        <Alert className="pk-nb-editor-alert" type="info" showIcon message={`Mới có ${keywords.length} từ khoá. Thêm cho đủ ${TEMPLATE_MIN_KEYWORDS} thì câu này mới tự gửi được.`} />
      )}
      {!suggestion && (
        <Field label="Nguồn" hint="Lấy thông tin từ đâu, để người sau kiểm lại.">
          <Input value={source} maxLength={300} onChange={(e) => setSource(e.target.value)} />
        </Field>
      )}
    </>
  );

  return (
    <Modal
      open
      centered
      width={680}
      className="pk-bot-modal"
      title={suggestion ? 'Sửa rồi duyệt' : item ? 'Sửa dòng sổ tay' : 'Thêm dòng sổ tay'}
      onCancel={onClose}
      destroyOnClose
      footer={
        <>
          {item && (
            <Button danger className="pk-bot-foot-left" disabled={busy} onClick={() => void toggle()}>
              {item.status === 'active' ? 'Ngưng dùng dòng này' : 'Dùng lại dòng này'}
            </Button>
          )}
          <Button onClick={onClose}>Huỷ</Button>
          <Button type="primary" loading={busy} disabled={!title.trim() || !body.trim() || !!kwError} onClick={() => void save()}>
            {suggestion ? 'Duyệt' : 'Lưu'}
          </Button>
        </>
      }
    >
      {item ? (
        <Tabs
          className="pk-nb-editor-tabs"
          size="small"
          items={[
            { key: 'edit', label: 'Nội dung', children: form },
            {
              key: 'history',
              label: `Lịch sử sửa · bản ${item.version}`,
              children: (
                <LoadState loading={history.loading} error={history.error} onRetry={history.reload} rows={2}>
                  <ol className="pk-nb-history">
                    {history.data?.history.map((h) => (
                      <li key={h.version}>
                        <div className="pk-nb-history-head">
                          <strong>Bản {h.version}</strong>
                          <span className="pk-bot-muted">
                            {fmtDateTime(h.changed_at)} · {h.changed_by ?? 'Hệ thống'}
                            {h.change_note ? ` · ${h.change_note}` : ''}
                          </span>
                        </div>
                        {h.title !== item.title && <div className="pk-bot-muted">Tên lúc đó: {h.title}</div>}
                        <p className="pk-nb-history-body">{h.body}</p>
                      </li>
                    ))}
                  </ol>
                  {history.data && !history.data.history.length && <p className="pk-bot-muted">Chưa có lịch sử sửa.</p>}
                </LoadState>
              ),
            },
          ]}
        />
      ) : (
        form
      )}
    </Modal>
  );
}
