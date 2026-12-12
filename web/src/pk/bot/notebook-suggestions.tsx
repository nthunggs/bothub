// Mục Chờ duyệt của Sổ tay: đề xuất từ phần học hằng tuần và từ màn Hội thoại bot; đặt bản hiện tại cạnh bản đề xuất để so.
import { Button } from 'antd';
import { useState } from 'react';
import { api, errMsg } from '../../api';
import { fmtDateTime } from '../../lib';
import type { KbSection, Suggestion } from '../../types';
import { EmptyPanel, Panel, useNotify } from './bot-kit';
import { SECTION_LABELS } from './notebook-md';

export function SuggestionList({ suggestions, onEdit, onDone }: { suggestions: Suggestion[]; onEdit: (s: Suggestion) => void; onDone: () => void }) {
  const toast = useNotify();
  const [busy, setBusy] = useState<number | null>(null);

  const decide = async (s: Suggestion, action: 'approve' | 'reject'): Promise<void> => {
    setBusy(s.id);
    try {
      await api(`/kb/suggestions/${s.id}/${action}`, { method: 'POST', body: action === 'approve' ? {} : undefined });
      toast(action === 'approve' ? 'Đã duyệt, bot dùng bản mới trong vòng 1 phút' : 'Đã bỏ đề xuất');
      onDone();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  if (!suggestions.length) {
    return <EmptyPanel title="Không có đề xuất nào chờ duyệt" text="Đề xuất mới đến từ phần học hằng tuần và từ nút Đưa câu sửa vào sổ tay ở màn Hội thoại bot." />;
  }
  return (
    <div className="pk-nb-sugs">
      {suggestions.map((s) => {
        const label = SECTION_LABELS[s.section as KbSection] ?? s.section;
        return (
          <Panel key={s.id} tight>
            <article className="pk-nb-sug">
              <div className="pk-nb-sug-head">
                <span className="pk-nb-chip">{label}</span>
                <span className={`pk-nb-chip ${s.item_id ? 'is-edit' : 'is-new'}`}>{s.item_id ? 'Sửa dòng có sẵn' : 'Dòng mới'}</span>
                <small className="pk-bot-muted">{fmtDateTime(s.created_at)}</small>
              </div>
              <h3>{s.title}</h3>
              {s.item_id && s.item_title && s.item_title !== s.title && <p className="pk-bot-muted pk-nb-sug-rename">Tên hiện tại: {s.item_title}</p>}
              {s.item_body ? (
                <div className="pk-nb-compare">
                  <div>
                    <span className="pk-nb-compare-label">Hiện tại</span>
                    <p className="pk-nb-compare-old">{s.item_body}</p>
                  </div>
                  <div>
                    <span className="pk-nb-compare-label">Đề xuất</span>
                    <p className="pk-nb-compare-new">{s.body}</p>
                  </div>
                </div>
              ) : (
                <p className="pk-nb-compare-new">{s.body}</p>
              )}
              {s.rationale && <p className="pk-nb-sug-why"><span>Lý do:</span> {s.rationale}</p>}
              <div className="pk-bot-actions">
                <Button type="primary" loading={busy === s.id} disabled={busy !== null && busy !== s.id} onClick={() => void decide(s, 'approve')}>Duyệt</Button>
                <Button disabled={busy !== null} onClick={() => onEdit(s)}>Sửa rồi duyệt</Button>
                <Button disabled={busy !== null} onClick={() => void decide(s, 'reject')}>Bỏ</Button>
              </div>
            </article>
          </Panel>
        );
      })}
    </div>
  );
}
