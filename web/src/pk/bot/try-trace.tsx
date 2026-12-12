// "Bot đã làm gì" của một câu thử: các bước theo đúng thứ tự máy chủ chạy (sổ tay, câu mẫu, AI, công cụ, lưới chặn,
// cần kiểm, kết quả), số đo của câu, nhật ký máy chủ nguyên văn; cùng khối giỏ và đơn nháp của lần thử, và bản chữ để chép.
import {
  BookOpenText, ChatCenteredText, CheckCircle, Robot, ShieldCheck, ShieldWarning, UserSwitch, WarningCircle, Wrench, XCircle,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { fmtVnd } from '../../lib';
import type { TryResult } from '../../types';
import type { TryMode, TrySource } from './try-session';
import './try-bot.css';

export const ROUTE_LABEL: Record<string, string> = { template: 'Câu mẫu', ai: 'AI soạn', handoff: 'Chuyển nhân viên', blocked: 'Bị chặn', skipped: 'Bỏ qua' };
export const CONF_LABEL: Record<string, string> = { high: 'cao', medium: 'vừa', low: 'thấp' };
export const MODE_TEXT: Record<TryMode, string> = { order: 'Bot tư vấn và tạo đơn (mới)', classic: 'Bot cũ' };
export const SOURCE_TEXT: Record<TrySource, string> = { inbox: 'Tin nhắn', comment: 'Bình luận' };
const ROUTE_TONE: Record<string, Tone> = { template: 'info', ai: 'ok', handoff: 'warn', blocked: 'bad', skipped: 'idle' };

type Tone = 'ok' | 'info' | 'warn' | 'bad' | 'idle';

export const seconds = (ms: number): string => `${(ms / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} giây`;
const num = (n: number): string => n.toLocaleString('vi-VN');

/** Nhãn kết quả của một câu: Câu mẫu, AI soạn, Chuyển nhân viên, Bị chặn */
export function RouteTag({ route }: { route: string }) {
  return <span className={`pk-try-route is-${ROUTE_TONE[route] ?? 'idle'}`}>{ROUTE_LABEL[route] ?? route}</span>;
}

/** Bot cũ trả công cụ kèm tham số; bot mới đã có dòng mô tả sẵn (actions). */
function classicTool(t: unknown): string {
  const u = (t ?? {}) as { name?: string; args?: Record<string, unknown> | null; count?: number };
  const a = u.args ?? {};
  const q = [a.ten_san_pham, a.vi, a.size, a.sku].filter((x) => typeof x === 'string' && x.trim()).join(', ');
  switch (u.name) {
    case 'tra_gia_ton_kho':
      return `Tra giá và tồn kho${q ? ` "${q}"` : ''} → ${u.count ?? 0} kết quả`;
    case 'xem_don_cu':
      return `Xem đơn cũ của khách → ${u.count ?? 0} đơn`;
    case 'tinh_bmi':
      return u.count ? `Tính BMI: cao ${String(a.chieu_cao_cm ?? '?')} cm, nặng ${String(a.can_nang_kg ?? '?')} kg` : 'Tính BMI: số đo chưa hợp lý';
    default:
      return `${u.name ?? 'Công cụ'} → ${u.count ?? 0} kết quả`;
  }
}

export const toolLines = (r: TryResult): string[] => (r.actions ? r.actions : r.tools.map(classicTool));

interface Step {
  key: string;
  tone: Tone;
  icon: ReactNode;
  title: string;
  lines?: string[];
}

/** Dựng các bước từ kết quả máy chủ; máy chủ cũ thiếu trường mới thì đọc lại từ nhật ký bước. */
export function traceSteps(r: TryResult): Step[] {
  const has = (s: string) => r.steps.some((x) => x.includes(s));
  const steps: Step[] = [];
  if (r.kb_count !== undefined) steps.push({ key: 'kb', tone: 'info', icon: <BookOpenText size={16} />, title: `Đọc sổ tay: ${num(r.kb_count)} dòng` });

  if (r.template) steps.push({ key: 'tpl', tone: 'info', icon: <ChatCenteredText size={16} />, title: 'Khớp câu mẫu', lines: [r.template.title] });
  else if (r.route === 'template') steps.push({ key: 'tpl', tone: 'info', icon: <ChatCenteredText size={16} />, title: 'Khớp câu mẫu' });
  else steps.push({ key: 'tpl', tone: 'idle', icon: <ChatCenteredText size={16} />, title: 'Không khớp câu mẫu' });

  const aiLine = r.ai_model ?? r.steps.find((s) => s.startsWith('AI trả lời: '))?.slice('AI trả lời: '.length);
  if (aiLine) steps.push({ key: 'ai', tone: 'info', icon: <Robot size={16} />, title: 'AI soạn câu', lines: [aiLine] });
  else if (has('Hết hạn mức AI')) steps.push({ key: 'ai', tone: 'bad', icon: <Robot size={16} />, title: 'Hết hạn mức AI tháng này, không gọi AI' });
  else if (r.route !== 'template') steps.push({ key: 'ai', tone: 'idle', icon: <Robot size={16} />, title: 'Không gọi AI' });

  const tools = toolLines(r);
  steps.push(tools.length
    ? { key: 'tool', tone: 'info', icon: <Wrench size={16} />, title: `Gọi công cụ: ${tools.length} lần`, lines: tools }
    : { key: 'tool', tone: 'idle', icon: <Wrench size={16} />, title: 'Không gọi công cụ' });

  if (!r.guard.ok) steps.push({ key: 'guard', tone: 'bad', icon: <ShieldWarning size={16} />, title: 'Lưới chặn giữ lại', lines: r.guard.reasons });
  else if (r.draft) steps.push({ key: 'guard', tone: 'ok', icon: <ShieldCheck size={16} />, title: 'Lưới chặn: đạt' });
  else steps.push({ key: 'guard', tone: 'idle', icon: <ShieldCheck size={16} />, title: 'Lưới chặn: không có câu để kiểm' });

  if (r.back_translation) {
    const bt = r.back_translation;
    steps.push({ key: 'back', tone: bt.vi ? 'info' : 'warn', icon: <ChatCenteredText size={16} />, title: bt.vi ? 'Dịch ngược sang tiếng Việt để kiểm cụm cấm' : 'Chưa dịch ngược được sang tiếng Việt', lines: bt.vi ? [bt.vi] : undefined });
  }
  if (r.check_notes?.length) steps.push({ key: 'check', tone: 'warn', icon: <WarningCircle size={16} />, title: 'Nhân viên cần kiểm', lines: r.check_notes });

  const reason = r.handoff_reason ?? (r.route === 'handoff' || r.route === 'blocked' ? r.guard.reasons[0] : undefined);
  if (r.route === 'handoff') steps.push({ key: 'end', tone: 'warn', icon: <UserSwitch size={16} />, title: 'Chuyển nhân viên', lines: reason ? [reason] : undefined });
  else if (r.route === 'blocked') steps.push({ key: 'end', tone: 'bad', icon: <XCircle size={16} />, title: 'Bị chặn, nhân viên sẽ nhận', lines: reason ? [reason] : undefined });
  else if (r.draft && r.back_translation) steps.push(r.back_translation.verdict === 'send'
    ? { key: 'end', tone: 'ok', icon: <CheckCircle size={16} />, title: 'Gian Tự gửi: sẽ tự gửi (lần thử này không gửi)' }
    : { key: 'end', tone: 'warn', icon: <UserSwitch size={16} />, title: 'Giữ nháp cho nhân viên, không tự gửi' });
  else if (r.draft) steps.push({ key: 'end', tone: 'ok', icon: <CheckCircle size={16} />, title: 'Bot trả lời (chỉ là nháp thử, không gửi)' });
  else steps.push({ key: 'end', tone: 'idle', icon: <CheckCircle size={16} />, title: 'Bot không soạn câu nào' });
  return steps;
}

/** Số đo của một câu: độ chắc, thời gian, chi phí, token */
export function TryMetrics({ r }: { r: TryResult }) {
  const items: [string, string][] = [
    ['Độ chắc', CONF_LABEL[r.confidence] ?? (r.confidence === 'n/a' ? 'không có' : r.confidence)],
    ['Thời gian', seconds(r.latencyMs)],
    ['Chi phí AI', fmtVnd(r.costVnd)],
  ];
  if (r.tokens) items.push(['Token vào / ra', `${num(r.tokens.input + r.tokens.cache_read)} / ${num(r.tokens.output)}`]);
  return (
    <dl className="pk-try-metrics">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
      {r.tokens && r.tokens.cache_read > 0 && <p className="pk-try-metrics-note">{num(r.tokens.cache_read)} token vào lấy từ cache</p>}
    </dl>
  );
}

/** Các bước bot đã làm cho một câu, kèm nhật ký máy chủ nguyên văn (thu gọn). */
export function TryTrace({ r }: { r: TryResult }) {
  return (
    <div className="pk-try-trace">
      <ol className="pk-try-flow">
        {traceSteps(r).map((s) => (
          <li key={s.key} className={`is-${s.tone}`}>
            <span className="pk-try-flow-icon" aria-hidden>{s.icon}</span>
            <div className="pk-try-flow-body">
              <strong>{s.title}</strong>
              {s.lines?.map((l, i) => <span key={i}>{l}</span>)}
            </div>
          </li>
        ))}
      </ol>
      <details className="pk-try-log">
        <summary>Nhật ký máy chủ ({r.steps.length} dòng)</summary>
        <ol>
          {r.steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      </details>
    </div>
  );
}

/** Giỏ và đơn nháp của lần thử (bot tư vấn và tạo đơn); chỉ nằm trong lần thử, không ghi gì. */
export function TryCart({ summary }: { summary: NonNullable<TryResult['summary']> }) {
  if (summary.cart.length === 0 && !summary.draft) return <p className="pk-try-empty-note">Giỏ trống. Gõ như khách muốn mua (vd "lấy 2 hộp") để bot đặt giỏ.</p>;
  return (
    <div className="pk-try-cart">
      {summary.cart.length > 0 && (
        <ul>
          {summary.cart.map((l, i) => (
            <li key={i}>
              <span>{l.title} <em>×{l.qty}</em></span>
              <span>{fmtVnd(l.price_vnd * l.qty)}</span>
            </li>
          ))}
          <li className="total">
            <span>Tổng giỏ</span>
            <span>{fmtVnd(summary.cart_total_vnd)}</span>
          </li>
        </ul>
      )}
      {summary.draft && (
        <div className="pk-try-draft">
          <strong>Đơn nháp: {summary.draft.lines.length} dòng, {fmtVnd(summary.draft.total_vnd)}</strong>
          <span>{summary.draft.customer.name} · {summary.draft.customer.phone}</span>
          <span>{summary.draft.customer.address}</span>
          {summary.draft.customer.note && <span>Ghi chú: {summary.draft.customer.note}</span>}
        </div>
      )}
    </div>
  );
}

/** Bản chữ của một câu thử để chép gửi người khác xem (không có chuỗi trạng thái). */
export function traceText(r: TryResult, ctx: { index: number; question: string; mode: TryMode; source: TrySource; bot?: string; page?: string }): string {
  const out = [
    `Thử bot · câu ${ctx.index + 1} · ${MODE_TEXT[ctx.mode]} · ${SOURCE_TEXT[ctx.source]}${ctx.bot ? ` · ${ctx.bot}` : ''}${ctx.page ? ` · ${ctx.page}` : ''}`,
    `Khách: ${ctx.question}`,
    `Bot: ${r.draft || '(không soạn câu nào)'}`,
    `Kết quả: ${ROUTE_LABEL[r.route] ?? r.route} · độ chắc ${CONF_LABEL[r.confidence] ?? r.confidence} · ${seconds(r.latencyMs)} · ${fmtVnd(r.costVnd)}`,
    '',
    'Bot đã làm gì:',
    ...traceSteps(r).flatMap((s) => [`- ${s.title}`, ...(s.lines ?? []).map((l) => `    ${l}`)]),
    '',
    'Nhật ký máy chủ:',
    ...r.steps.map((s) => `- ${s}`),
  ];
  return out.join('\n');
}
