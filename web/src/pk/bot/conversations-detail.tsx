// Khung bên phải trang Hội thoại bot: một lượt theo thứ tự đọc khách hỏi → bot soạn → nhân viên gửi, nút xử lý ở đầu khung.
import { Alert, Button, Tag } from 'antd';
import { BookOpenText, CaretDown, CaretUp, ChatCircleText, Headset, Robot, WarningCircle } from '@phosphor-icons/react';
import { useMemo, useState, type ReactNode } from 'react';
import { api, errMsg, useApi } from '../../api';
import { fmtDateTime, fmtVnd, OUTCOME_LABEL, platformLabel, SOURCE_LABEL, wordDiff } from '../../lib';
import type { TurnDetail, TurnListItem } from '../../types';
import { LoadState, useNotify } from './bot-kit';

const OUTCOME_COLOR: Record<string, string> = { drafted: 'blue', sent: 'green', handoff: 'orange', blocked: 'red', error: 'red', skipped: 'default' };
const STAFF_LABEL: Record<NonNullable<TurnListItem['staff_action']>, string> = { verbatim: 'Gửi nguyên câu bot', edited: 'Nhân viên sửa', discarded: 'Nhân viên bỏ nháp' };
const STAFF_COLOR: Record<NonNullable<TurnListItem['staff_action']>, string> = { verbatim: 'green', edited: 'gold', discarded: 'default' };
const CONFIDENCE_LABEL: Record<string, string> = { high: 'cao', medium: 'vừa', low: 'thấp' };
const FROM_LABEL: Record<string, string> = { customer: 'Khách', staff: 'Nhân viên' };

export const OutcomeTag = ({ outcome }: { outcome: string }) => (
  <Tag color={OUTCOME_COLOR[outcome]} className="pk-turns-tag">
    {OUTCOME_LABEL[outcome] ?? outcome}
  </Tag>
);

export const StaffTag = ({ action }: { action: TurnListItem['staff_action'] }) =>
  action ? (
    <Tag color={STAFF_COLOR[action]} className="pk-turns-tag">
      {STAFF_LABEL[action]}
    </Tag>
  ) : null;

function DiffView({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => wordDiff(before, after), [before, after]);
  return (
    <p className="pk-turns-text staff">
      {parts.map((p, i) => (
        <span key={i} className={p.type === 'del' ? 'pk-bot-diff-del' : p.type === 'add' ? 'pk-bot-diff-add' : undefined}>
          {p.text}
        </span>
      ))}
    </p>
  );
}

function Step({ icon, title, extra, children }: { icon: ReactNode; title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="pk-turns-step">
      <h3 className="pk-turns-step-head">
        <span className="pk-turns-step-icon">{icon}</span>
        <span>{title}</span>
        {extra}
      </h3>
      <div className="pk-turns-step-body">{children}</div>
    </section>
  );
}

/** Khung chi tiết một lượt. `onChanged` gọi sau khi đưa câu sửa vào sổ tay để danh sách và số đếm tải lại. */
export function TurnDetailPane({ id, onChanged }: { id: number; onChanged: () => void }) {
  const toast = useNotify();
  const { data, loading, error, reload } = useApi<{ turn: TurnDetail }>(`/turns/${id}`);
  const [busy, setBusy] = useState(false);
  const [showCtx, setShowCtx] = useState(false);
  const t = data?.turn.id === id ? data.turn : undefined;

  const act = async (path: string, okText: string): Promise<void> => {
    setBusy(true);
    try {
      await api(`/turns/${id}/${path}`, { method: 'POST' });
      toast(okText);
      onChanged();
      reload();
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const ctx = t?.context_messages ?? [];
  const edited = !!(t?.draft_text && t.staff_final_text && t.staff_final_text !== t.draft_text);
  const meta = t
    ? [
        t.latency_ms != null ? `Bot soạn trong ${(t.latency_ms / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} giây` : null,
        t.cost_vnd != null && Number(t.cost_vnd) > 0 ? `Chi phí ${fmtVnd(Number(t.cost_vnd))}` : null,
        t.confidence && CONFIDENCE_LABEL[t.confidence] ? `Độ chắc chắn ${CONFIDENCE_LABEL[t.confidence]}` : null,
      ].filter(Boolean)
    : [];

  return (
    <div className="pk-turns-detail" aria-live="polite">
      <LoadState loading={loading && !t} error={error} onRetry={reload} rows={8}>
        {t && (
          <>
            <header className="pk-turns-detail-head">
              <div className="pk-turns-detail-title">
                <h2>{t.customer_name ?? 'Khách'}</h2>
                <p>
                  {t.page_name} · {platformLabel(t.platform)} · {SOURCE_LABEL[t.source] ?? t.source} · <span className="pk-bot-num">{fmtDateTime(t.created_at)}</span>
                </p>
                <div className="pk-turns-tags">
                  <OutcomeTag outcome={t.outcome} />
                  <StaffTag action={t.staff_action} />
                  <span className="pk-turns-id">Lượt #{t.id}</span>
                </div>
              </div>
              {t.staff_final_text && (
                <div className="pk-turns-actions">
                  <Button type="primary" icon={<BookOpenText size={16} />} disabled={busy} onClick={() => void act('to-suggestion', 'Đã đưa câu sửa vào mục Chờ duyệt của sổ tay')}>
                    Đưa câu sửa vào sổ tay
                  </Button>
                </div>
              )}
            </header>

            {(t.outcome === 'handoff' || t.platform_rule_note) && (
              <div className="pk-turns-alerts">
                {t.outcome === 'handoff' && <Alert type="warning" showIcon message="Bot đã chuyển hội thoại này cho nhân viên." />}
                {t.platform_rule_note && <Alert type="info" showIcon message={t.platform_rule_note} />}
              </div>
            )}

            <div className="pk-turns-steps">
              <Step icon={<ChatCircleText size={16} />} title="Khách hỏi">
                {ctx.length > 0 && (
                  <>
                    <button type="button" className="pk-turns-ctx-toggle" aria-expanded={showCtx} onClick={() => setShowCtx((v) => !v)}>
                      {showCtx ? <CaretUp size={14} /> : <CaretDown size={14} />}
                      {showCtx ? 'Ẩn tin trước đó' : `Xem ${ctx.length} tin trước đó`}
                    </button>
                    {showCtx && (
                      <ul className="pk-turns-ctx">
                        {ctx.map((m, i) => (
                          <li key={i} className={m.from === 'customer' ? 'customer' : 'shop'}>
                            <span>{FROM_LABEL[m.from] ?? 'Page'}</span>
                            {m.text?.trim() || <em>tin không có chữ</em>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
                {t.customer_message.trim() ? <p className="pk-turns-text customer">{t.customer_message}</p> : <p className="pk-turns-none">Khách gửi tin không có chữ (ảnh, nhãn dán hoặc biểu tượng).</p>}
              </Step>

              <Step icon={<Robot size={16} />} title="Bot soạn">
                {t.draft_text ? <p className="pk-turns-text bot">{t.draft_text}</p> : <p className="pk-turns-none">Bot không soạn câu nào.</p>}
                {t.outcome_reason && (
                  <p className="pk-turns-reason">
                    <strong>Lý do:</strong> {t.outcome_reason}
                  </p>
                )}
                {t.guard_result && !t.guard_result.ok && t.guard_result.reasons.length > 0 && (
                  <div className="pk-turns-guard">
                    <strong>
                      <WarningCircle size={16} /> Câu bị giữ lại vì
                    </strong>
                    <ul>
                      {t.guard_result.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </Step>

              <Step
                icon={<Headset size={16} />}
                title="Nhân viên gửi thật"
                extra={
                  edited ? (
                    <span className="pk-bot-legend pk-turns-legend">
                      <span><i className="pk-bot-dot del" />Bot viết, nhân viên bỏ</span>
                      <span><i className="pk-bot-dot add" />Nhân viên thêm</span>
                    </span>
                  ) : undefined
                }
              >
                {t.staff_final_text ? (
                  edited ? <DiffView before={t.draft_text!} after={t.staff_final_text} /> : <p className="pk-turns-text staff">{t.staff_final_text}</p>
                ) : (
                  <p className="pk-turns-none">{t.staff_action === 'discarded' ? 'Nhân viên bỏ câu bot soạn, chưa ghi lại câu gửi thay.' : 'Chưa có câu nhân viên gửi.'}</p>
                )}
              </Step>
            </div>

            {meta.length > 0 && <footer className="pk-turns-meta">{meta.join(' · ')}</footer>}
          </>
        )}
      </LoadState>
    </div>
  );
}
