// Tính chỉ số thống kê kiểu Pancake từ các dòng tin đã tải. Hàm thuần: không đụng DB, giờ theo Asia/Ho_Chi_Minh.
// Định nghĩa theo tài liệu Pancake và quy trình đã duyệt:
//  - Lượt tương tác: nhân viên là bên nhắn đầu tiên cho khách trong ngày; mỗi khách một lượt mỗi ngày (tin nhắn và bình luận tính chung);
//    riêng "tin nhắn" và "bình luận" đếm theo từng loại hội thoại nên cộng lại có thể lớn hơn tổng. Tin của bot không phải tương tác.
//  - Khách mới: khách lần đầu nhắn hoặc bình luận tới trang. Khách cũ nhắn lại: khách đã có từ ngày trước và hôm nay nhắn tin.
//  - Phiên: một lượt qua lại; từ tin đầu của khách (chưa được nhân viên trả lời) tới tin đầu của nhân viên, tính cho nhân viên đó. Tin bot bỏ qua.
//  - Thời gian phản hồi: chỉ đếm phần nằm trong giờ làm việc của gian.
//  - Lượt gắn thẻ thực tế = lần gắn trừ lần gỡ.
//  - Tin tự động: tin của trang không gửi từ botHub và thuộc một trong các loại sau: thẻ do sàn tự gửi; tin hộp thư đã gắn cờ tự động của Meta;
//    lời chào gửi trước khi khách nhắn câu nào (lời chào của quảng cáo, chỉ xét kênh Meta); tin đến trong 10 giây sau tin khách. Hai loại cuối không áp dụng cho tin
//    gửi từ công cụ khác (Pancake, Sapo Chat): đó là người bấm gửi. Tin tự động đếm số tin ở dòng riêng,
//    bỏ qua như tin bot khi tính phiên, thời gian phản hồi, tương tác và số điện thoại mang về.
//  - Đơn chốt: đơn nhân viên bấm duyệt tạo lên Sapo từ hội thoại botHub, tính cho người bấm duyệt theo ngày duyệt (bot dựng nháp vẫn tính cho người duyệt);
//    đơn tạo thẳng trên Sapo hay Pancake không có trong dữ liệu này. Người duyệt đã bị xoá gom vào một dòng riêng (UNKNOWN_STAFF).
//  - Hội thoại tin nhắn mới: hội thoại hộp thư có tin đầu tiên của khách rơi vào kỳ; hội thoại chỉ có tin của trang thì chưa tính.
import { bucketKey, bucketKeys, businessMs, dayKey, DEFAULT_WORK_HOURS, hourOf, inRange, type Mode, previousRange, type Range, type WorkHours } from './time.js';

export type Src = 'inbox' | 'comment';
export interface Msg {
  conv: number;
  page: number;
  /** Khoá khách: gian + mã khách trên nền tảng (hoặc hội thoại nếu không có mã) */
  key: string;
  src: Src;
  sender: 'customer' | 'bot' | 'staff';
  staff: number | null;
  at: number;
  /**
   * Lúc botHub nhận được tin (ms). Thường sát `at`; muộn hơn `at` quá IMPORT_LAG_MS nghĩa là tin được nhập về làm lịch sử
   * (nối gian mới, kéo lịch sử). Không có thì coi như nhận ngay lúc gửi.
   */
  known?: number;
  /** Tin trang do máy gửi (xem markAuto): có đếm số tin ở dòng "Tin tự động", không mở/đóng phiên, không tính tương tác */
  auto?: boolean;
  /**
   * Tin nhắn riêng gửi từ bình luận, bản nằm ở hội thoại bình luận, khi hội thoại hộp thư của khách đã có chính tin đó:
   * vẫn đóng phiên trả lời bình luận và tính tương tác, nhưng không đếm vào số tin (đã đếm một lần là tin nhắn ở hộp thư).
   */
  dup?: boolean;
}
export interface NewConv {
  conv: number;
  page: number;
  src: Src;
  firstAt: number;
}
export interface PhoneHit {
  conv: number;
  page: number;
  phone: string;
  at: number;
}
export interface LabelMeta {
  id: number;
  name: string;
  tone: number;
}
export interface LabelEvent {
  label: number;
  at: number;
  delta: 1 | -1;
}
export interface ClosedOrder {
  page: number;
  /** Người bấm duyệt; null khi tài khoản đã bị xoá */
  staff: number | null;
  /** Lúc duyệt (approved_at) */
  at: number;
}
export interface Inputs {
  /** Tin trong khoảng tải (kỳ xem + kỳ trước) và tin khách còn chờ trả lời từ trước khoảng đó, xếp theo hội thoại rồi thời gian */
  msgs: Msg[];
  /** Khách có tin đầu tiên (mọi thời gian) rơi vào khoảng tải: khoá → mốc. Khách không có ở đây là khách cũ. */
  firstSeen: Map<string, number>;
  /** Hội thoại có tin đầu tiên của khách rơi vào khoảng tải (firstAt là mốc tin khách đó) */
  newConvs: NewConv[];
  /** Số điện thoại khách gửi, mọi thời gian tới hết kỳ xem */
  phones: PhoneHit[];
  /**
   * Tin của người (nhân viên) gần nhất trước khoảng tải, theo hội thoại, cho những hội thoại khách gửi dãy số trong kỳ xem.
   * Để "số điện thoại mang về" vẫn tính đúng người khi tin của họ nằm trước phần đã nạp. Thiếu thì coi như không có.
   */
  priorStaff?: Map<number, { staff: number; at: number }>;
  workHours: Map<number, WorkHours>;
  labels: LabelMeta[];
  labelEvents: LabelEvent[];
  /** Đơn chốt (đã duyệt) trong khoảng tải; thiếu thì coi như không có */
  orders?: ClosedOrder[];
}

/** Mã giả cho tin trang gửi mà không gắn tài khoản botHub nào: trả lời từ Pancake, app của sàn, hoặc tin tự động. */
export const NO_STAFF = 0;
/** Mã giả cho tin tự động: thẻ do sàn tự gửi và tin trả lời đến nhanh hơn người gõ được. */
export const AUTO_STAFF = -1;
/** Mã giả cho người duyệt đơn đã bị xoá tài khoản: không phải tin ngoài botHub, nên không dùng NO_STAFF. Không có tên thì hiện "Nhân viên đã xoá". */
export const UNKNOWN_STAFF = -2;
const orderStaff = (o: ClosedOrder): number => o.staff ?? UNKNOWN_STAFF;
/** Đơn chốt có ngày duyệt trong kỳ. */
const ordersIn = (inp: Inputs, r: Range): ClosedOrder[] => (inp.orders ?? []).filter((o) => inRange(o.at, r));
const staffOf = (m: Msg): number => (m.auto ? AUTO_STAFF : (m.staff ?? NO_STAFF));

/** Loại tin Shopee do sàn tự gửi thay gian (voucher tự động, thẻ mời đánh giá, thẻ vận chuyển, trả hàng…), không phải nhân viên gõ. */
export const AUTO_MESSAGE_TYPES = new Set(['voucher', 'crm_order_rate', 'crm_item_list', 'chat_order_invitation_card', 'track_rr_status_card', 'logistics_card', 'return_refund_card']);
/** Tin trang gửi ngoài botHub đến trong khoảng này sau tin khách thì coi là máy trả lời: người không đọc và gõ kịp. */
export const AUTO_REPLY_MS = 10_000;

/** Dấu hiệu đi kèm tin của trang (lấy từ DB) để nhận tin tự động; thiếu dấu nào thì coi như không có. */
export interface AutoHints {
  /** meta.message_type của tin */
  type?: string | null;
  /** Hộp thư đã gắn cờ tin tự động của Meta (meta.auto) */
  flagged?: boolean;
  /** Tin gửi từ công cụ khác như Pancake, Sapo Chat (có mã app không phải của Meta): người bấm gửi */
  tool?: boolean;
  /** Tin kênh Meta gửi khi khách chưa nhắn câu nào trong hội thoại: lời chào của quảng cáo */
  greeting?: boolean;
}

/**
 * Đánh dấu tin tự động trong danh sách đã xếp theo hội thoại rồi thời gian. Chỉ xét tin trang không gắn tài khoản botHub
 * (tin nhân viên gửi từ botHub không bao giờ là tự động): thẻ hệ thống của sàn, tin đã gắn cờ tự động của Meta, lời chào gửi trước khi khách nhắn,
 * hoặc tin đến trong AUTO_REPLY_MS sau tin khách liền trước. Lời chào và tin đến nhanh gửi từ công cụ khác là người gửi, không phải máy.
 */
export function markAuto<T extends Pick<Msg, 'conv' | 'sender' | 'staff' | 'at' | 'auto'>>(msgs: (T & AutoHints)[]): T[] {
  let prev: Pick<Msg, 'conv' | 'sender' | 'at'> | null = null;
  for (const m of msgs) {
    if (m.sender === 'bot') continue;
    if (prev && prev.conv !== m.conv) prev = null;
    if (m.sender === 'staff' && m.staff === null) {
      const fast = prev !== null && prev.sender === 'customer' && m.at - prev.at < AUTO_REPLY_MS;
      const byMachine = !m.tool && (fast || m.greeting === true);
      if (byMachine || m.flagged === true || (m.type != null && AUTO_MESSAGE_TYPES.has(m.type))) m.auto = true;
    }
    prev = m;
  }
  return msgs;
}

export function pctChange(cur: number, prev: number): number | null {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 10000) / 100;
}

const sortedByTime = (msgs: Msg[]): Msg[] => [...msgs].sort((a, b) => a.at - b.at);

function groupByConv(msgs: Msg[]): Msg[][] {
  const g = new Map<number, Msg[]>();
  for (const m of msgs) {
    const arr = g.get(m.conv);
    if (arr) arr.push(m);
    else g.set(m.conv, [m]);
  }
  return [...g.values()].map((a) => a.sort((x, y) => x.at - y.at));
}

// ---------- Phiên trả lời ----------
export interface Session {
  conv: number;
  page: number;
  src: Src;
  staff: number;
  start: number;
  end: number;
  /**
   * Thời gian phản hồi tính trong giờ làm việc (ms). null = không đo được: tin khách và câu trả lời đều là lịch sử nhập về,
   * botHub không chứng kiến lần trả lời đó. Phiên vẫn được đếm, chỉ không góp vào trung bình thời gian phản hồi.
   */
  respMs: number | null;
}

/** botHub nhận tin muộn hơn giờ gửi quá mức này thì coi là tin lịch sử nhập về (không phải trễ mạng thông thường). */
export const IMPORT_LAG_MS = 24 * 3_600_000;

/** Trung bình thời gian phản hồi của các phiên đo được; không phiên nào đo được thì null. */
export function avgResp(ss: readonly Session[]): number | null {
  const measured = ss.filter((s) => s.respMs !== null);
  return measured.length ? measured.reduce((a, s) => a + (s.respMs as number), 0) / measured.length : null;
}

export function buildSessions(inp: Inputs): Session[] {
  const out: Session[] = [];
  for (const conv of groupByConv(inp.msgs)) {
    let pending: { at: number; known: number } | null = null;
    for (const m of conv) {
      if (m.sender === 'bot' || m.auto) continue;
      if (m.sender === 'customer') {
        if (pending === null) pending = { at: m.at, known: m.known ?? m.at };
      } else if (pending !== null) {
        const wh = inp.workHours.get(m.page) ?? DEFAULT_WORK_HOURS;
        // Tin khách nhập về làm lịch sử: trước lúc nhập không ai trả lời trong botHub được, nên đồng hồ chạy từ lúc botHub nhận tin.
        // Câu trả lời cũng có từ trước lúc nhập (cả hai đều là lịch sử) thì không đo.
        const imported = pending.known - pending.at > IMPORT_LAG_MS;
        const respMs = !imported ? businessMs(pending.at, m.at, wh) : m.at >= pending.known ? businessMs(pending.known, m.at, wh) : null;
        out.push({ conv: m.conv, page: m.page, src: m.src, staff: staffOf(m), start: pending.at, end: m.at, respMs });
        pending = null;
      }
    }
  }
  return out;
}

// ---------- Lượt tương tác ----------
export interface Inter {
  at: number;
  staff: number;
  isNew: boolean;
  src: Src;
}

export function interactions(inp: Inputs, r: Range): { total: Inter[]; bySrc: Inter[] } {
  const total: Inter[] = [];
  const bySrc: Inter[] = [];
  const seenDay = new Set<string>();
  const seenSrc = new Set<string>();
  for (const m of sortedByTime(inp.msgs)) {
    if (m.sender !== 'staff' || m.auto) continue;
    const day = dayKey(m.at);
    const first = inp.firstSeen.get(m.key);
    const it: Inter = { at: m.at, staff: staffOf(m), isNew: first !== undefined && dayKey(first) === day, src: m.src };
    const k1 = `${m.key}|${day}`;
    if (!seenDay.has(k1)) {
      seenDay.add(k1);
      if (inRange(m.at, r)) total.push(it);
    }
    const k2 = `${k1}|${m.src}`;
    if (!seenSrc.has(k2)) {
      seenSrc.add(k2);
      if (inRange(m.at, r)) bySrc.push(it);
    }
  }
  return { total, bySrc };
}

/** Nhân viên nhắn đầu tiên trong mỗi hội thoại (để tính hội thoại mới theo người). */
function firstStaffOfConv(inp: Inputs): Map<number, { staff: number; at: number }> {
  const out = new Map<number, { staff: number; at: number }>();
  for (const conv of groupByConv(inp.msgs)) {
    const m = conv.find((x) => x.sender === 'staff' && !x.auto);
    if (m) out.set(m.conv, { staff: staffOf(m), at: m.at });
  }
  return out;
}

const countBy = <T>(items: T[], keyOf: (x: T) => string): Map<string, number> => {
  const m = new Map<string, number>();
  for (const x of items) m.set(keyOf(x), (m.get(keyOf(x)) ?? 0) + 1);
  return m;
};
const zeroed = (keys: string[], cols: string[]): Map<string, Record<string, number>> => new Map(keys.map((k) => [k, Object.fromEntries(cols.map((c) => [c, 0]))]));
const sumRows = (rows: object[], cols: string[]): Record<string, number> => Object.fromEntries(cols.map((c) => [c, rows.reduce((s, r) => s + ((r as Record<string, number>)[c] ?? 0), 0)]));

// ---------- Tab Trang ----------
export const PAGE_COLS = ['newCust', 'phoneDay', 'phoneNew', 'custComments', 'custMessages', 'pageComments', 'pageMessages', 'newMsgConv', 'returning', 'orders'] as const;
type PageCol = (typeof PAGE_COLS)[number];
export type PageRow = Record<PageCol, number> & { key: string };

export function pageTable(inp: Inputs, r: Range, mode: Mode): { rows: PageRow[]; total: Record<PageCol, number> } {
  const cols = [...PAGE_COLS];
  const acc = zeroed(bucketKeys(r, mode), cols);
  const bump = (t: number, col: PageCol): void => {
    const row = acc.get(bucketKey(t, mode));
    if (row) row[col]! += 1;
  };
  const returnSeen = new Set<string>();
  for (const m of sortedByTime(inp.msgs)) {
    if (!inRange(m.at, r)) continue;
    if (m.sender === 'customer') {
      bump(m.at, m.src === 'comment' ? 'custComments' : 'custMessages');
      if (m.src === 'inbox') {
        const f = inp.firstSeen.get(m.key);
        const k = `${m.key}|${dayKey(m.at)}`;
        if ((f === undefined || dayKey(f) !== dayKey(m.at)) && !returnSeen.has(k)) {
          returnSeen.add(k);
          bump(m.at, 'returning');
        }
      }
    } else if (!m.dup) bump(m.at, m.src === 'comment' ? 'pageComments' : 'pageMessages');
  }
  for (const t of inp.firstSeen.values()) if (inRange(t, r)) bump(t, 'newCust');
  for (const c of inp.newConvs) if (c.src === 'inbox' && inRange(c.firstAt, r)) bump(c.firstAt, 'newMsgConv');
  for (const o of ordersIn(inp, r)) bump(o.at, 'orders');
  // Số điện thoại: "trong ngày" tính mỗi số một lần mỗi ngày (xem theo giờ thì nằm ở khung giờ của lần gửi đầu trong ngày, nên tổng không đổi theo cách xem),
  // "mới" là lần đầu xuất hiện ở trang
  const firstPhone = new Map<string, number>();
  for (const p of inp.phones) {
    const k = `${p.page}:${p.phone}`;
    const prev = firstPhone.get(k);
    if (prev === undefined || p.at < prev) firstPhone.set(k, p.at);
  }
  const phoneSeen = new Set<string>();
  for (const p of inp.phones) {
    if (!inRange(p.at, r)) continue;
    const k = `${p.page}:${p.phone}|${dayKey(p.at)}`;
    if (!phoneSeen.has(k)) {
      phoneSeen.add(k);
      bump(p.at, 'phoneDay');
    }
  }
  for (const t of firstPhone.values()) if (inRange(t, r)) bump(t, 'phoneNew');
  const rows = [...acc.entries()].map(([key, v]) => ({ key, ...v }) as PageRow);
  return { rows, total: sumRows(rows, cols) as Record<PageCol, number> };
}

// ---------- Tab Nhân viên ----------
export interface StaffRow {
  staff: number;
  /** Chưa tính được (nền tảng chưa có dữ liệu) */
  msgFromComment: null;
  comments: number;
  commentSessions: number;
  messages: number;
  messageSessions: number;
  avgRespMs: number | null;
  phonesBrought: number;
  orders: number;
  replyRatio: number | null;
}

function staffAgg(inp: Inputs, r: Range, sessions: Session[], pick: (staff: number, at: number) => boolean): Omit<StaffRow, 'staff' | 'replyRatio'> {
  let comments = 0;
  let messages = 0;
  for (const m of inp.msgs) {
    if (m.sender !== 'staff' || m.dup || !inRange(m.at, r) || !pick(staffOf(m), m.at)) continue;
    if (m.src === 'comment') comments++;
    else messages++;
  }
  const ss = sessions.filter((s) => inRange(s.end, r) && pick(s.staff, s.end));
  const resp = avgResp(ss);
  return {
    msgFromComment: null,
    comments,
    commentSessions: ss.filter((s) => s.src === 'comment').length,
    messages,
    messageSessions: ss.filter((s) => s.src === 'inbox').length,
    avgRespMs: resp,
    phonesBrought: 0,
    orders: 0,
  };
}

/**
 * Số điện thoại mang về: tính cho nhân viên nhắn gần nhất trước khi khách gửi số; khách tự gửi trước khi có nhân viên trả lời thì không tính.
 * Mỗi số của một gian tính một lần mỗi ngày, ở lần gửi đầu tiên trong ngày có nhân viên nhắn trước đó (cùng cách với "SĐT trong ngày"),
 * và người nhắn trước được tìm cả ở trước khoảng tải (priorStaff). Nhờ vậy số của một ngày không đổi theo kỳ đang xem,
 * và số của cả kỳ bằng tổng các ngày. Trả về từng lượt (ai, lúc nào) để gom theo người và theo thời gian.
 */
function phonesBroughtBy(inp: Inputs, r: Range): { staff: number; at: number }[] {
  const staffByConv = new Map<number, Msg[]>();
  for (const m of inp.msgs) if (m.sender === 'staff' && !m.auto) (staffByConv.get(m.conv) ?? staffByConv.set(m.conv, []).get(m.conv)!).push(m);
  const seen = new Set<string>();
  const out: { staff: number; at: number }[] = [];
  for (const p of [...inp.phones].sort((a, b) => a.at - b.at)) {
    if (!inRange(p.at, r)) continue;
    const loaded = (staffByConv.get(p.conv) ?? []).filter((m) => m.at < p.at).sort((a, b) => b.at - a.at)[0];
    const earlier = inp.priorStaff?.get(p.conv);
    const who = loaded ? staffOf(loaded) : earlier && earlier.at < p.at ? earlier.staff : undefined;
    if (who === undefined) continue;
    const k = `${p.page}:${p.phone}|${dayKey(p.at)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ staff: who, at: p.at });
  }
  return out;
}

/** Từ các tin trước khoảng tải (đã xếp theo hội thoại rồi thời gian, kèm dấu hiệu tự động): tin của người gần nhất của mỗi hội thoại. */
export function lastHumanStaff(msgs: (Pick<Msg, 'conv' | 'sender' | 'staff' | 'at' | 'auto'> & AutoHints)[]): Map<number, { staff: number; at: number }> {
  const out = new Map<number, { staff: number; at: number }>();
  for (const m of markAuto(msgs)) if (m.sender === 'staff' && !m.auto) out.set(m.conv, { staff: m.staff ?? NO_STAFF, at: m.at });
  return out;
}

export interface StaffTable {
  byStaff: StaffRow[];
  total: Omit<StaffRow, 'staff' | 'replyRatio'>;
  byTime: ({ key: string } & Omit<StaffRow, 'staff'>)[];
  top5Fastest: { staff: number; avgRespMs: number }[];
}

/** Ít hơn chừng này phiên trong kỳ thì chưa xếp hạng "phản hồi nhanh nhất": vài phiên may mắn không nói lên tốc độ. Cùng ngưỡng với Chấm điểm CS. */
export const TOP_FASTEST_MIN_SESSIONS = 20;

export function staffTable(inp: Inputs, r: Range, mode: Mode, only: Set<number> | null): StaffTable {
  const sessions = buildSessions(inp);
  const allStaff = new Set<number>();
  for (const m of inp.msgs) if (m.sender === 'staff' && inRange(m.at, r)) allStaff.add(staffOf(m));
  for (const s of sessions) if (inRange(s.end, r)) allStaff.add(s.staff);
  // Người mang về số điện thoại trong kỳ cũng có dòng, dù tin của họ nằm trước kỳ (khách quay lại gửi số sau vài ngày)
  const brought = phonesBroughtBy(inp, r);
  for (const b of brought) allStaff.add(b.staff);
  // Người chỉ có đơn chốt trong kỳ (không nhắn tin) cũng có dòng
  const closed = ordersIn(inp, r);
  for (const o of closed) allStaff.add(orderStaff(o));
  const ids = [...allStaff].filter((id) => !only || only.has(id)).sort((a, b) => a - b);
  const picked = (id: number): boolean => !only || only.has(id);
  const everyone = staffAgg(inp, r, sessions, () => true);
  const grandReplies = everyone.comments + everyone.messages;
  const ratio = (c: number, m: number): number | null => (grandReplies ? (c + m) / grandReplies : null);
  const byStaff: StaffRow[] = ids.map((id) => {
    const a = staffAgg(inp, r, sessions, (s) => s === id);
    return { staff: id, ...a, phonesBrought: brought.filter((b) => b.staff === id).length, orders: closed.filter((o) => orderStaff(o) === id).length, replyRatio: ratio(a.comments, a.messages) };
  });
  const totalAgg = staffAgg(inp, r, sessions, (s) => picked(s));
  const total = { ...totalAgg, phonesBrought: byStaff.reduce((s, x) => s + x.phonesBrought, 0), orders: byStaff.reduce((s, x) => s + x.orders, 0) };
  const byTime = bucketKeys(r, mode).map((key) => {
    const a = staffAgg(inp, r, sessions, (s, at) => picked(s) && bucketKey(at, mode) === key);
    const phonesBrought = brought.filter((b) => picked(b.staff) && bucketKey(b.at, mode) === key).length;
    const orders = closed.filter((o) => picked(orderStaff(o)) && bucketKey(o.at, mode) === key).length;
    return { key, staff: 0, ...a, phonesBrought, orders, replyRatio: ratio(a.comments, a.messages) } as { key: string } & StaffRow;
  });
  const top5Fastest = byStaff
    .filter((s) => s.avgRespMs !== null && s.staff !== NO_STAFF && s.messageSessions + s.commentSessions >= TOP_FASTEST_MIN_SESSIONS)
    .map((s) => ({ staff: s.staff, avgRespMs: s.avgRespMs as number }))
    .sort((a, b) => a.avgRespMs - b.avgRespMs)
    .slice(0, 5);
  return { byStaff, total, byTime: byTime.map(({ staff: _s, ...rest }) => rest), top5Fastest };
}

// ---------- Tab Tương tác ----------
export const INTER_COLS = ['oldCust', 'newCust', 'total', 'messages', 'comments', 'newMsgConv'] as const;
type InterCol = (typeof INTER_COLS)[number];
export type InterRow = Record<InterCol, number> & { key: string };

function interAgg(total: Inter[], bySrc: Inter[], newConvs: number): Record<InterCol, number> {
  return {
    oldCust: total.filter((i) => !i.isNew).length,
    newCust: total.filter((i) => i.isNew).length,
    total: total.length,
    messages: bySrc.filter((i) => i.src === 'inbox').length,
    comments: bySrc.filter((i) => i.src === 'comment').length,
    newMsgConv: newConvs,
  };
}

export interface EngagementResult {
  block: Record<InterCol, number>;
  prevBlock: Record<InterCol, number>;
  byTime: InterRow[];
  byStaff: ({ staff: number } & Record<InterCol, number>)[];
  total: Record<InterCol, number>;
  /** Hội thoại tin nhắn mới chưa có nhân viên nào nhắn: không thuộc dòng nhân viên nào, để bảng theo nhân viên cộng lại bằng dòng tổng. 0 khi đang lọc theo người. */
  noStaffNewMsgConv: number;
}

export function engagement(inp: Inputs, r: Range, mode: Mode, only: Set<number> | null): EngagementResult {
  const picked = (s: number): boolean => !only || only.has(s);
  const firstStaff = firstStaffOfConv(inp);
  const convOwner = (c: NewConv): number | null => firstStaff.get(c.conv)?.staff ?? null;
  const newConvOf = (range: Range, pick: (c: NewConv) => boolean): NewConv[] =>
    inp.newConvs.filter((c) => c.src === 'inbox' && inRange(c.firstAt, range) && pick(c));
  const passConv = (c: NewConv): boolean => {
    if (!only) return true;
    const o = convOwner(c);
    return o !== null && only.has(o);
  };
  const forRange = (range: Range): Record<InterCol, number> => {
    const it = interactions(inp, range);
    return interAgg(
      it.total.filter((i) => picked(i.staff)),
      it.bySrc.filter((i) => picked(i.staff)),
      newConvOf(range, passConv).length,
    );
  };
  const it = interactions(inp, r);
  const tot = it.total.filter((i) => picked(i.staff));
  const src = it.bySrc.filter((i) => picked(i.staff));
  const byTime = bucketKeys(r, mode).map((key) => {
    const ok = (t: number): boolean => bucketKey(t, mode) === key;
    return {
      key,
      ...interAgg(
        tot.filter((i) => ok(i.at)),
        src.filter((i) => ok(i.at)),
        newConvOf(r, passConv).filter((c) => ok(c.firstAt)).length,
      ),
    } as InterRow;
  });
  const staffIds = [...new Set([...it.total, ...it.bySrc].map((i) => i.staff))].filter(picked).sort((a, b) => a - b);
  const byStaff = staffIds.map((id) => ({
    staff: id,
    ...interAgg(
      tot.filter((i) => i.staff === id),
      src.filter((i) => i.staff === id),
      newConvOf(r, (c) => convOwner(c) === id).length,
    ),
  }));
  const noStaffNewMsgConv = only ? 0 : newConvOf(r, (c) => convOwner(c) === null).length;
  return { block: forRange(r), prevBlock: forRange(previousRange(r)), byTime, byStaff, total: sumRows(byTime, [...INTER_COLS]) as Record<InterCol, number>, noStaffNewMsgConv };
}

// ---------- Tab Thẻ hội thoại ----------
export interface LabelRow {
  id: number;
  name: string;
  tone: number;
  attach: number;
  detach: number;
  net: number;
  /** Lượt gắn thực tế theo nhóm thời gian */
  byBucket: Record<string, number>;
}

export function labelStats(inp: Inputs, r: Range, mode: Mode): { rows: LabelRow[]; keys: string[]; top5: LabelRow[]; share: { id: number; name: string; tone: number; share: number }[]; totalNet: number } {
  const keys = bucketKeys(r, mode);
  const rows: LabelRow[] = inp.labels.map((l) => ({ id: l.id, name: l.name, tone: l.tone, attach: 0, detach: 0, net: 0, byBucket: Object.fromEntries(keys.map((k) => [k, 0])) }));
  const byId = new Map(rows.map((x) => [x.id, x]));
  for (const e of inp.labelEvents) {
    const row = byId.get(e.label);
    if (!row || !inRange(e.at, r)) continue;
    if (e.delta === 1) row.attach++;
    else row.detach++;
    row.net += e.delta;
    const k = bucketKey(e.at, mode);
    row.byBucket[k] = (row.byBucket[k] ?? 0) + e.delta;
  }
  const used = rows.filter((x) => x.attach > 0);
  const top5 = [...used].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name)).slice(0, 5);
  const totalNet = used.reduce((s, x) => s + Math.max(0, x.net), 0);
  const share = used.map((x) => ({ id: x.id, name: x.name, tone: x.tone, share: totalNet ? Math.max(0, x.net) / totalNet : 0 }));
  return { rows: rows.filter((x) => x.attach > 0 || x.detach > 0), keys, top5, share, totalNet };
}

// ---------- Tab Tổng quan ----------
export interface OverviewResult {
  keys: string[];
  series: { totalInter: number[]; newCust: number[]; orders: number[]; msgs: number[]; comments: number[]; newMsgConv: number[]; custMessages: number[]; custComments: number[] };
  totals: { totalInter: number; orders: number; messages: number; comments: number; newMsgConv: number; newCust: number; custMessages: number; custComments: number };
  prev: { totalInter: number; messages: number; comments: number; newMsgConv: number; newCust: number };
  care: { avgRespMs: number | null; within5Rate: number | null; sessions: number; prevAvgRespMs: number | null };
  byHour: number[];
  topLabels: { id: number; name: string; tone: number; net: number }[];
  topStaff: { staff: number; messageSessions: number; commentSessions: number }[];
}

export const FAST_REPLY_MS = 5 * 60_000;

export function overview(inp: Inputs, r: Range, only: Set<number> | null): OverviewResult {
  const keys = bucketKeys(r, 'day');
  const picked = (s: number): boolean => !only || only.has(s);
  const eng = engagement(inp, r, 'day', only);
  // Đơn chốt của người được chọn (đang lọc theo người thì chỉ đơn do họ duyệt)
  const page = pageTable(only ? { ...inp, orders: (inp.orders ?? []).filter((o) => picked(orderStaff(o))) } : inp, r, 'day');
  const sessions = buildSessions(inp).filter((s) => picked(s.staff));
  const careOf = (range: Range): { avg: number | null; within: number | null; n: number } => {
    const ss = sessions.filter((s) => inRange(s.end, range));
    const measured = ss.filter((s) => s.respMs !== null);
    return {
      avg: avgResp(ss),
      within: measured.length ? measured.filter((s) => (s.respMs as number) <= FAST_REPLY_MS).length / measured.length : null,
      n: ss.length,
    };
  };
  const cur = careOf(r);
  const prevCare = careOf(previousRange(r));
  const byHour = Array.from({ length: 24 }, () => 0);
  for (const m of inp.msgs) if (m.sender === 'customer' && inRange(m.at, r)) byHour[hourOf(m.at)]!++;
  const labels = labelStats(inp, r, 'day');
  const sessionsInRange = sessions.filter((s) => inRange(s.end, r));
  const staffCount = new Map<number, { messageSessions: number; commentSessions: number }>();
  for (const s of sessionsInRange) {
    const c = staffCount.get(s.staff) ?? { messageSessions: 0, commentSessions: 0 };
    if (s.src === 'comment') c.commentSessions++;
    else c.messageSessions++;
    staffCount.set(s.staff, c);
  }
  const col = (c: InterCol): number[] => eng.byTime.map((x) => x[c]);
  const pg = (c: PageCol): number[] => page.rows.map((x) => x[c]);
  return {
    keys,
    series: { totalInter: col('total'), newCust: pg('newCust'), orders: pg('orders'), msgs: col('messages'), comments: col('comments'), newMsgConv: pg('newMsgConv'), custMessages: pg('custMessages'), custComments: pg('custComments') },
    totals: { totalInter: eng.block.total, orders: page.total.orders, messages: eng.block.messages, comments: eng.block.comments, newMsgConv: page.total.newMsgConv, newCust: page.total.newCust, custMessages: page.total.custMessages, custComments: page.total.custComments },
    prev: {
      totalInter: eng.prevBlock.total,
      messages: eng.prevBlock.messages,
      comments: eng.prevBlock.comments,
      newMsgConv: pageTable(inp, previousRange(r), 'day').total.newMsgConv,
      newCust: pageTable(inp, previousRange(r), 'day').total.newCust,
    },
    care: { avgRespMs: cur.avg, within5Rate: cur.within, sessions: cur.n, prevAvgRespMs: prevCare.avg },
    byHour,
    topLabels: labels.top5.map((l) => ({ id: l.id, name: l.name, tone: l.tone, net: l.net })),
    topStaff: [...staffCount.entries()]
      .map(([staff, c]) => ({ staff, ...c }))
      .sort((a, b) => b.messageSessions + b.commentSessions - (a.messageSessions + a.commentSessions))
      .slice(0, 5),
  };
}

/** Chuẩn hoá số điện thoại Việt Nam về dạng 0xxxxxxxxx; không phải số di động hợp lệ thì null. */
export function normalizePhone(raw: string): string | null {
  const d = raw.replace(/[\s.()-]/g, '');
  const m = /^(?:\+?84|0)([35789][0-9]{8})$/.exec(d);
  return m ? `0${m[1]}` : null;
}
