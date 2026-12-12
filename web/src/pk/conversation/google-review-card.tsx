// Thẻ đánh giá Google ghim trên đầu khung chat (thay thẻ bài viết của hội thoại bình luận): số sao, đã trả lời trên Google chưa,
// việc AI đã làm theo luật số sao, nháp AI (bấm để đổ vào ô soạn), nút "AI soạn trả lời". Gửi tin trong ô soạn = đăng câu trả lời công khai.
import { Star } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { AiDraftActions } from './ai-draft';
import { fmtDateTime } from './utils';

interface ReviewRes {
  stars: number;
  has_reply: boolean;
  reply_at: string | null;
  ai_draft: string | null;
  ai_draft_at: string | null;
  rule_state: string | null;
  rule_action: string | null;
  rule_note: string | null;
}

const ACTION_TEXT: Record<string, string> = { auto: 'AI tự trả lời', draft: 'AI soạn nháp', alert: 'Báo gấp và soạn nháp', none: 'Không xử lý tự động' };

export function GoogleReviewCard({ slot, convId, version, onUseText, onError }: { /** Chỗ đặt hai nút AI ở đầu khung chat */ slot: HTMLElement | null; convId: number; /** Đổi khi có tin mới để tải lại trạng thái */ version: string; onUseText: (t: string) => void; onError: (msg: string) => void }) {
  const { data, reload } = useApi<ReviewRes>(`/inbox/conversations/${convId}/google-review?v=${encodeURIComponent(version)}`);
  const [busy, setBusy] = useState(false);
  if (!data) return null;
  const draft = (): void => {
    setBusy(true);
    api<{ text: string }>(`/inbox/conversations/${convId}/google-review/draft`, { method: 'POST' })
      .then((r) => {
        onUseText(r.text);
        reload();
      })
      .catch((e: unknown) => onError(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="pk-greview" role="note" aria-label="Đánh giá Google">
      <span className="pk-greview-stars" aria-label={data.stars ? `${data.stars} trên 5 sao` : 'Không rõ số sao'}>
        {[1, 2, 3, 4, 5].map((n) => <Star key={n} size={14} weight={n <= data.stars ? 'fill' : 'regular'} color={n <= data.stars ? '#f5a623' : undefined} aria-hidden />)}
      </span>
      <span className={`pk-greview-state${data.has_reply ? ' ok' : ''}`}>
        {data.has_reply ? `Đã trả lời trên Google${data.reply_at ? ` · ${fmtDateTime(data.reply_at)}` : ''}` : 'Chưa trả lời'}
      </span>
      {data.rule_action && data.rule_state && data.rule_state !== 'pending' && (
        <span className="pk-dim pk-clip" title={data.rule_note ?? undefined}>{ACTION_TEXT[data.rule_action] ?? data.rule_action}{data.rule_state === 'failed' ? ' (lỗi)' : ''}</span>
      )}
      <AiDraftActions
        slot={slot} draftText={data.ai_draft} busy={busy} onUse={onUseText} onDraft={draft}
        draftTip="AI soạn câu trả lời theo số sao, lời khách và giọng văn trong Cài đặt; chữ đổ vào ô soạn để bạn sửa rồi gửi"
      />
      <div className="pk-dim pk-greview-note">Gửi tin ở ô soạn sẽ đăng câu trả lời công khai trên Google{data.has_reply ? ' và thay câu trả lời cũ' : ''}.</div>
    </div>
  );
}
