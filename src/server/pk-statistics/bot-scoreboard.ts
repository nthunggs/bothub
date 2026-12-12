// Bảng điểm bot theo tuần: 6 số đo để biết bot có khá lên sau mỗi lần sửa luật hay Sổ tay.
// Tuần tính từ thứ Hai, giờ Việt Nam. Chỉ là truy vấn và phép đếm, không gọi AI.
import { query } from '../../db/index.js';
import { pricedWithoutAsk } from '../../inbox/order-bot/gates.js';
import { DAY_MS, dayKey, dayStart, dowOf } from './time.js';

export const MAX_WEEKS = 26;
const TOP_REASONS = 5;
const NO_REASON = 'không ghi lý do';
/** Công cụ giỏ và đơn của bot mới: lượt có dùng thì được nêu giá (đang chốt giỏ, chốt đơn). */
const CART_TOOL = /gio|don_nhap/;
/** Lý do bot ghi ở lượt bị giữ nháp chờ nhân viên kiểm: "Cần kiểm: …" (giá lệch, món hết, công cụ lỗi) và "giữ nháp: …" (thẻ sản phẩm). */
const HELD_REASON = /^(Cần kiểm:|giữ nháp:)/;

export interface TurnRow {
  week: string;
  outcome: 'sent' | 'handoff' | 'drafted';
  outcome_reason: string | null;
  draft_text: string | null;
  customer_message: string;
  /** Tên công cụ bot gọi trong lượt */
  tools: string[];
  /** Các câu khách nhắn ngay trước lượt này, cũ trước mới sau */
  customer_texts: string[];
  /** Khách có nhắn tiếp trong 24 giờ sau câu bot đã gửi */
  replied: boolean;
  /** Câu bot gửi đã qua đủ 24 giờ: mới biết chắc khách có nhắn tiếp hay không */
  settled: boolean;
}

export interface OrderRow {
  week: string;
  convs: number;
  approved: number;
}

export interface BotWeek {
  /** Thứ Hai đầu tuần, 'YYYY-MM-DD' giờ Việt Nam */
  week: string;
  /** Lượt bot xử lý: đã gửi, chuyển nhân viên, soạn nháp. Không tính lượt bỏ qua. */
  turns: number;
  sent: number;
  handoff: number;
  drafted: number;
  /** Lượt bị giữ nháp vì cần nhân viên kiểm (giá lệch, món hết, thẻ sản phẩm, công cụ lỗi) */
  held: number;
  /** Lượt có câu trả lời nêu giá khi khách không hỏi */
  price_unasked: number;
  /** Lượt đã gửi, đã qua đủ 24 giờ, mà khách nhắn tiếp trong 24 giờ đó */
  replied: number;
  /** Lượt đã gửi đã qua đủ 24 giờ: mẫu số của tỉ lệ khách nhắn tiếp. Câu chưa đủ 24 giờ chưa tính vì chưa biết kết quả. */
  replied_base: number;
  /** Hội thoại bot dựng được đơn nháp, và số đơn nhân viên đã duyệt */
  order_convs: number;
  order_approved: number;
  handoff_reasons: { reason: string; count: number }[];
}

/** Thứ Hai (00:00 giờ VN) của tuần chứa mốc t, đổi ra ms UTC. */
export const weekStart = (t: number): number => dayStart(t) - ((dowOf(t) + 6) % 7) * DAY_MS;

/** Khoá các tuần cần hiện, cũ trước mới sau, tuần cuối là tuần chứa `now`. */
export function weekKeys(now: number, weeks: number): string[] {
  const last = weekStart(now);
  return Array.from({ length: weeks }, (_, i) => dayKey(last - (weeks - 1 - i) * 7 * DAY_MS));
}

const blank = (week: string): BotWeek => ({ week, turns: 0, sent: 0, handoff: 0, drafted: 0, held: 0, price_unasked: 0, replied: 0, replied_base: 0, order_convs: 0, order_approved: 0, handoff_reasons: [] });

/** Gộp các lượt và đơn nháp thành một dòng cho mỗi tuần (tuần không có gì vẫn có dòng số 0). */
export function scoreWeeks(keys: string[], turns: TurnRow[], orders: OrderRow[]): BotWeek[] {
  const byWeek = new Map(keys.map((k) => [k, blank(k)]));
  const reasons = new Map<string, Map<string, number>>();
  for (const t of turns) {
    const w = byWeek.get(t.week);
    if (!w) continue;
    w.turns++;
    w[t.outcome]++;
    if (t.outcome === 'handoff') {
      const m = reasons.get(t.week) ?? new Map<string, number>();
      const key = t.outcome_reason?.trim() || NO_REASON;
      m.set(key, (m.get(key) ?? 0) + 1);
      reasons.set(t.week, m);
      continue;
    }
    if (t.outcome === 'drafted' && HELD_REASON.test(t.outcome_reason ?? '')) w.held++;
    if (t.outcome === 'sent' && t.settled) {
      w.replied_base++;
      if (t.replied) w.replied++;
    }
    const texts = t.customer_texts.at(-1) === t.customer_message ? t.customer_texts : [...t.customer_texts, t.customer_message];
    if (t.draft_text && pricedWithoutAsk(t.draft_text, texts, t.tools.some((n) => CART_TOOL.test(n)))) w.price_unasked++;
  }
  for (const o of orders) {
    const w = byWeek.get(o.week);
    if (!w) continue;
    w.order_convs += o.convs;
    w.order_approved += o.approved;
  }
  for (const [week, m] of reasons) {
    byWeek.get(week)!.handoff_reasons = [...m]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'vi'))
      .slice(0, TOP_REASONS);
  }
  return keys.map((k) => byWeek.get(k)!);
}

const WEEK_SQL = (col: string): string => `to_char(date_trunc('week', ${col} AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`;

/** Bảng điểm của các gian trong `weeks` tuần gần nhất, tính tới `now`. */
export async function botScoreboard(pageIds: number[], weeks: number, now: number = Date.now()): Promise<BotWeek[]> {
  const keys = weekKeys(now, weeks);
  const since = new Date(weekStart(now) - (weeks - 1) * 7 * DAY_MS).toISOString();
  const turns = await query<Omit<TurnRow, 'tools'> & { tools: string[] | null }>(
    `SELECT ${WEEK_SQL('t.created_at')} AS week, t.outcome, t.outcome_reason, t.draft_text, t.customer_message,
            (SELECT coalesce(jsonb_agg(e->>'name'), '[]'::jsonb)
               FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.tools_used) = 'array' THEN t.tools_used ELSE '[]'::jsonb END) e) AS tools,
            (SELECT coalesce(jsonb_agg(x.text ORDER BY x.i), '[]'::jsonb)
               FROM (SELECT e->>'text' AS text, i
                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.context_messages) = 'array' THEN t.context_messages ELSE '[]'::jsonb END) WITH ORDINALITY a(e, i)
                      WHERE e->>'from' = 'customer' AND e->>'text' IS NOT NULL
                      ORDER BY i DESC LIMIT 4) x) AS customer_texts,
            (t.outcome = 'sent' AND EXISTS (
               SELECT 1 FROM messages m
                WHERE m.conversation_id = CASE WHEN t.conversation_id ~ '^[0-9]{1,18}$' THEN t.conversation_id::bigint END
                  AND m.sender = 'customer' AND m.at > t.created_at AND m.at <= t.created_at + interval '24 hours')) AS replied,
            (t.created_at <= $3::timestamptz - interval '24 hours') AS settled
       FROM turns t
      WHERE t.page_id = ANY($1::bigint[]) AND t.created_at >= $2::timestamptz AND t.created_at <= $3::timestamptz
        AND t.outcome IN ('sent', 'handoff', 'drafted')`,
    [pageIds, since, new Date(now).toISOString()],
  );
  const orders = await query<{ week: string; convs: number; approved: number }>(
    `SELECT ${WEEK_SQL('created_at')} AS week, count(DISTINCT conversation_id)::int AS convs,
            (count(DISTINCT conversation_id) FILTER (WHERE status = 'approved'))::int AS approved
       FROM draft_orders
      WHERE page_id = ANY($1::bigint[]) AND source = 'bot' AND created_at >= $2::timestamptz AND created_at <= $3::timestamptz
      GROUP BY 1`,
    [pageIds, since, new Date(now).toISOString()],
  );
  return scoreWeeks(
    keys,
    turns.map((t) => ({ ...t, tools: (t.tools ?? []).filter((n): n is string => typeof n === 'string') })),
    orders.map((o) => ({ week: o.week, convs: Number(o.convs), approved: Number(o.approved) })),
  );
}

export interface BotCoverage {
  /** Gian đang xem: đã gắn bot chưa, công tắc bot có bật không, bot làm gì ở tin nhắn và bình luận */
  selected: { id: number; name: string; has_bot: boolean; bot_on: boolean; mode_inbox: string; mode_comment: string }[];
  /** Gian khác (trong danh sách được phép xem) có lượt bot trong các tuần đang hiện, nhiều lượt xếp trước */
  others: { id: number; name: string; turns: number }[];
}

/**
 * Tình trạng bot của các gian đang xem và các gian khác có số liệu bot trong `weeks` tuần gần nhất.
 * Dùng để giải thích một bảng toàn số 0: gian chưa gắn bot, bot đang tắt, hay bot chạy ở gian khác.
 * `allowed` là các gian người xem có quyền xem bảng điểm.
 */
export async function botCoverage(pageIds: number[], allowed: number[], weeks: number, now: number = Date.now()): Promise<BotCoverage> {
  const since = new Date(weekStart(now) - (weeks - 1) * 7 * DAY_MS).toISOString();
  const selected = await query<{ id: number; name: string; has_bot: boolean; bot_on: boolean; mode_inbox: string; mode_comment: string }>(
    `SELECT id, name, (bot_id IS NOT NULL) AS has_bot, enabled AS bot_on, mode_inbox, mode_comment FROM pages WHERE id = ANY($1::bigint[]) ORDER BY id`,
    [pageIds],
  );
  const others = await query<{ id: number; name: string; turns: number }>(
    `SELECT p.id, p.name, count(*)::int AS turns
       FROM turns t JOIN pages p ON p.id = t.page_id
      WHERE t.page_id = ANY($1::bigint[]) AND NOT (t.page_id = ANY($2::bigint[]))
        AND t.created_at >= $3::timestamptz AND t.created_at <= $4::timestamptz AND t.outcome IN ('sent', 'handoff', 'drafted')
      GROUP BY p.id, p.name ORDER BY turns DESC, p.id LIMIT 10`,
    [allowed, pageIds, since, new Date(now).toISOString()],
  );
  return {
    selected: selected.map((p) => ({ ...p, id: Number(p.id) })),
    others: others.map((p) => ({ id: Number(p.id), name: p.name, turns: Number(p.turns) })),
  };
}
