// Nút "Dùng nháp AI" và "AI soạn trả lời" dùng chung cho mọi kênh, đặt ở đầu khung chat cùng hàng với Xong, giao việc, thông tin.
// Thẻ đánh giá Google và trợ lý soạn của các kênh khác vẽ hai nút vào đúng chỗ đó qua `slot`. AI chỉ soạn chữ vào ô soạn; nhân viên sửa rồi tự bấm gửi.
import { Tooltip } from 'antd';
import { MagicWand, Sparkle, SpinnerGap, WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { api, errMsg, useApi } from '../../api';

export function AiDraftActions({ slot, draftText, busy, onUse, onDraft, draftTip }: {
  /** Chỗ đặt nút ở đầu khung chat (chat-pane tạo); chưa có thì chưa vẽ */
  slot: HTMLElement | null;
  /** Nháp mới nhất (null = chưa có, ẩn nút "Dùng nháp AI") */
  draftText: string | null;
  busy: boolean;
  onUse: (t: string) => void;
  onDraft: () => void;
  draftTip: string;
}) {
  if (!slot) return null;
  return createPortal(
    <span className="pk-ai-acts" role="group" aria-label="Trợ lý AI soạn trả lời">
      {draftText && (
        <Tooltip title={<span style={{ whiteSpace: 'pre-wrap' }}>{draftText}</span>}>
          <button type="button" className="pk-ai-btn ghost" onClick={() => onUse(draftText)}>
            <MagicWand size={16} weight="fill" aria-hidden />Dùng nháp AI
          </button>
        </Tooltip>
      )}
      <Tooltip title={draftTip}>
        <button type="button" className="pk-ai-btn" aria-busy={busy} disabled={busy} onClick={onDraft}>
          {busy ? <SpinnerGap size={16} className="pk-ai-spin" aria-hidden /> : <Sparkle size={16} weight="fill" aria-hidden />}
          {busy ? 'AI đang soạn' : 'AI soạn trả lời'}
        </button>
      </Tooltip>
    </span>,
    slot,
  );
}

interface AssistRes {
  enabled: boolean;
  draft: { text: string; note: string; at: string; by: string | null } | null;
}

/**
 * Trợ lý soạn của các kênh (trừ Google): AI đọc các tin gần nhất, tra sản phẩm, giá, tồn, chính sách rồi soạn câu trả lời vào ô soạn.
 * Khác bot: không tự gửi, không đổi trạng thái hội thoại. Nháp của bot đang chờ duyệt cũng dùng được qua nút "Dùng nháp AI".
 */
export function AiAssistBar({ slot, convId, version, botDraftText, onUseText, onError }: {
  /** Chỗ đặt hai nút AI ở đầu khung chat */
  slot: HTMLElement | null;
  convId: number;
  /** Đổi khi có tin mới để tải lại trạng thái */
  version: string;
  /** Nháp bot đang chờ duyệt của hội thoại (nếu có), dùng khi chưa có nháp của trợ lý */
  botDraftText: string | null;
  onUseText: (t: string) => void;
  onError: (msg: string) => void;
}) {
  const { data, reload } = useApi<AssistRes>(`/inbox/conversations/${convId}/ai-assist?v=${encodeURIComponent(version)}`);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ convId: number; text: string; note: string } | null>(null);
  if (!data?.enabled) return null;
  const mine = fresh?.convId === convId ? fresh : data.draft;
  const note = mine?.note ?? '';
  const draft = (): void => {
    setBusy(true);
    api<{ text: string; note: string }>(`/inbox/conversations/${convId}/ai-assist/draft`, { method: 'POST' })
      .then((r) => {
        setFresh({ convId, text: r.text, note: r.note });
        onUseText(r.text);
        reload();
      })
      .catch((e: unknown) => onError(errMsg(e)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <AiDraftActions
        slot={slot} draftText={mine?.text ?? botDraftText} busy={busy} onUse={onUseText} onDraft={draft}
        draftTip="AI đọc các tin gần nhất, tra sản phẩm, giá, tồn và chính sách rồi soạn câu trả lời vào ô soạn để bạn sửa và tự gửi"
      />
      {/* Chỉ hiện dải khi nháp có điều nhân viên phải tự kiểm */}
      {note && (
        <div className="pk-aiassist" role="note">
          <WarningCircle size={14} weight="fill" aria-hidden />
          <span className="pk-clip" title={note}>Nháp AI cần kiểm: {note}</span>
        </div>
      )}
    </>
  );
}
