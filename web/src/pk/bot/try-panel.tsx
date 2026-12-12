// Khung chat thử bot gọn (cột phải của Sổ tay): gõ như khách, xem câu bot soạn. Không gửi cho ai.
// Hai chế độ: "Bot tư vấn và tạo đơn (mới)" (công cụ tìm sản phẩm, giỏ, đơn nháp, tra đơn; giỏ và đơn nháp chỉ trong lần thử,
// không ghi gì) và "Bot cũ" (sổ tay, câu mẫu). Chế độ mới nhớ hội thoại thử (tối đa 10 câu) và trạng thái giỏ giữa các câu.
// Màn Thử bot đầy đủ (chat bên trái, "Bot đã làm gì" bên phải) ở try-bot-page.tsx, dùng chung phiên thử try-session.ts.
import { Button, Input, Segmented } from 'antd';
import { PaperPlaneRight } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fmtVnd } from '../../lib';
import { CONF_LABEL, ROUTE_LABEL, TryCart, TryTrace, seconds, toolLines } from './try-trace';
import { TRY_SUGGESTED, useTrySession, type TryMode, type TrySource } from './try-session';

export function TryPanel({ botId, pageId, showSteps, orderDefault = false }: { botId: number | null; pageId?: number; showSteps?: boolean; orderDefault?: boolean }) {
  const s = useTrySession({ botId, pageId, orderDefault });
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (s.turns.length > 0) endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [s.turns]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const msg = text;
    setText('');
    void s.send(msg);
  };

  return (
    <div className="pk-bot-try">
      <div className="pk-bot-try-top">
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Segmented<TryMode>
            aria-label="Bot dùng để thử"
            value={s.mode}
            onChange={s.setMode}
            options={[
              { value: 'order', label: 'Bot tư vấn và tạo đơn (mới)' },
              { value: 'classic', label: 'Bot cũ' },
            ]}
          />
          <Segmented<TrySource>
            aria-label="Loại tin thử"
            value={s.source}
            onChange={s.setSource}
            options={[
              { value: 'inbox', label: 'Inbox' },
              { value: 'comment', label: 'Comment' },
            ]}
          />
        </span>
        {s.turns.length > 0 && (
          <Button size="small" onClick={s.reset}>
            Xoá cuộc thử
          </Button>
        )}
      </div>
      {s.mode === 'order' && s.source === 'comment' && <small className="pk-bot-muted">Bình luận: bot chỉ tra cứu và trả lời ngắn, không giỏ, không đơn; khách muốn mua thì bot mời nhắn riêng.</small>}
      <div className="pk-bot-chat" aria-live="polite">
        {s.turns.length === 0 && (
          <div className="pk-bot-chat-empty">
            <p className="pk-bot-muted">
              {!botId ? 'Chọn bot trước khi thử.' : s.mode === 'order'
                ? 'Gõ như khách, nhiều câu nối tiếp (vd "lấy 2 hộp" rồi "giao về 12 Tôn Thất Tùng, SĐT …"). Bot tra Sapo thật, giỏ và đơn nháp chỉ trong lần thử, không ghi gì, không gửi cho ai.'
                : 'Gõ một câu như khách hỏi. Bot trả lời thử, không gửi cho ai.'}
            </p>
            <div className="pk-bot-suggest">
              {TRY_SUGGESTED.slice(0, 3).map((q) => (
                <Button key={q} size="small" shape="round" disabled={!botId} onClick={() => void s.send(q)}>
                  {q}
                </Button>
              ))}
            </div>
          </div>
        )}
        {s.turns.map((t, i) => (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="pk-bot-bubble customer">{t.text}</div>
            {t.result && (
              <div className="pk-bot-bubble bot">
                {t.result.draft || <em>Bot không soạn câu nào</em>}
                <small>
                  {ROUTE_LABEL[t.result.route] ?? t.result.route} · chắc chắn {CONF_LABEL[t.result.confidence] ?? t.result.confidence} · {seconds(t.result.latencyMs)} · {fmtVnd(t.result.costVnd)}
                  {t.result.tokens && ` · ${(t.result.tokens.input + t.result.tokens.cache_read).toLocaleString('vi-VN')} token vào (${t.result.tokens.cache_read.toLocaleString('vi-VN')} từ cache), ${t.result.tokens.output.toLocaleString('vi-VN')} token ra`}
                </small>
                {t.result.back_translation && (
                  <small>
                    {t.result.back_translation.vi ? `Bản dịch ngược tiếng Việt: ${t.result.back_translation.vi}` : 'Chưa dịch ngược được sang tiếng Việt'}
                    {' · '}{t.result.back_translation.verdict === 'send' ? 'Gian Tự gửi: sẽ tự gửi' : 'Giữ nháp, không tự gửi'}
                  </small>
                )}
                {!t.result.guard.ok && <small className="pk-bot-bad">{t.result.check_notes?.length ? 'Cần kiểm' : 'Bị chặn'}: {t.result.guard.reasons.join('; ')}</small>}
                {t.result.check_notes && t.result.check_notes.length > 0 && t.result.guard.ok && <small className="pk-bot-bad">Cần kiểm: {t.result.check_notes.join('; ')}</small>}
                {toolLines(t.result).length > 0 && <small>Bot đã làm: {toolLines(t.result).join(' · ')}</small>}
              </div>
            )}
            {t.error && <div className="pk-bot-bubble error">{t.error}</div>}
            {!t.result && !t.error && <div className="pk-bot-bubble bot pk-bot-muted">Bot đang soạn…</div>}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <form className="pk-bot-chat-input" onSubmit={submit}>
        <Input value={text} maxLength={2000} placeholder="Nhập câu khách hỏi" aria-label="Câu khách hỏi" disabled={!botId} onChange={(e) => setText(e.target.value)} />
        <Button type="primary" htmlType="submit" disabled={!botId || s.busy || !text.trim()} aria-label="Gửi thử" icon={<PaperPlaneRight size={16} weight="fill" />} />
      </form>
      {s.summary && (s.summary.cart.length > 0 || s.summary.draft) && (
        <div className="pk-bot-steps">
          <h3>Giỏ và đơn nháp của lần thử (không ghi gì)</h3>
          <TryCart summary={s.summary} />
        </div>
      )}
      {showSteps && s.last && (
        <div className="pk-bot-steps">
          <h3>Bot đã làm gì</h3>
          <TryTrace r={s.last} />
        </div>
      )}
    </div>
  );
}
