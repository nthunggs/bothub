// Số liệu chăm sóc khách, không gọi AI. Port từ bộ tính số liệu CS gốc viết bằng Python: cùng định nghĩa lượt, thời gian chờ,
// điểm tốc độ, cách chọn mẫu, nên cùng bộ tin thì ra cùng số với script (có bài kiểm đối chiếu). Hàm thuần, không đụng DB.
//
// - Một lượt = khách nhắn (một hay nhiều tin liền nhau) cho tới tin trả lời đầu tiên của bot hoặc nhân viên; lượt tính cho người trả lời.
// - Thời gian chờ chỉ đếm số phút nằm trong giờ trực (đêm không tính).
// - Điểm tốc độ của lượt: 100 nếu trong mục tiêu, giảm đều về 0 ở mức trần. Điểm của người = trung bình các lượt.
// - Điểm tổng = trung bình có trọng số của các phần có điểm; phần chưa có thì bỏ ra và ghi vào `chua_cham`.
// Điểm doanh thu = 100 × doanh thu của người / doanh thu cao nhất trong các nhân viên có trả lời cùng kỳ; kỳ không có đơn nào thì để trống (không có gì để so).
// Doanh thu là tiền hàng của đơn nháp đã duyệt (xem loadOrders ở runner.ts); script cũ không có phần này.
import { createHash } from 'node:crypto';
import { BOT_LABEL, CS_CONFIG, defaultWorkHours, PLATFORM_LABEL, type CsConfig } from './config.js';
import { PyRandom } from './py-shuffle.js';
import { businessMs, dayKey, dayStart, dowOf, hourOf, type WorkHours } from '../pk-statistics/time.js';

export const NOBODY_LABEL = 'Chưa ai trả lời';
const MIN_MS = 60_000;

export interface CsMsg {
  /** Mã hội thoại (chuỗi) */
  conversation: string;
  /** Gian (tên hoặc mã) dùng để tra giờ trực và hiện ở bảng */
  shop: string;
  platform: string;
  /** Nguồn hội thoại; không ghi thì là hộp thư */
  src?: 'inbox' | 'comment';
  sender: 'customer' | 'bot' | 'staff';
  /** Người trả lời: '' với khách, BOT_LABEL với bot, mã người dùng (hoặc PLATFORM_LABEL khi trả lời thẳng trên sàn) với nhân viên */
  who: string;
  /** ms UTC */
  at: number;
  text: string;
}

/** Chuẩn hoá tên: cùng một tên gõ theo hai kiểu dấu tiếng Việt (NFC, NFD) hay thừa dấu cách vẫn là một người. */
export function normName(name: string | null | undefined): string {
  return String(name ?? '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ');
}

/** round(x, 1) của Python: làm tròn theo giá trị thật của số double, hoà (.25, .75) thì về số chẵn. */
export function round1(x: number): number {
  if (Number.isInteger(x * 4) && !Number.isInteger(x * 2)) {
    const t = x * 10;
    const f = Math.floor(t);
    return (f % 2 === 0 ? f : f + 1) / 10;
  }
  return Number(x.toFixed(1));
}

export function speedScore(waitMin: number, target: number, ceiling: number): number {
  if (waitMin <= target) return 100;
  if (waitMin >= ceiling) return 0;
  return (100 * (ceiling - waitMin)) / (ceiling - target);
}

const pct = (part: number, whole: number): number | null => (whole ? round1((100 * part) / whole) : null);

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return round1(s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2);
}

function p90(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return round1(s[Math.min(s.length - 1, Math.floor(0.9 * s.length))]!);
}

/** Che email, số điện thoại và dãy số dài trước khi đưa hội thoại cho người hoặc AI chấm. */
export function mask(text: string): string {
  let t = text.replace(/[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+\.[\p{L}\p{N}_.-]+/gu, '[email]');
  t = t.replace(/(?:\+?84|0)\d(?:[ .-]?\d){7,9}/g, '[số điện thoại]');
  return t.replace(/\d{9,}/g, '[dãy số]');
}

const ADDRESS_RE =
  /(?:số\s*)?\d+[\p{L}\d/-]*\s*(?:,\s*)?(?:đường|phố|ngõ|ngách|hẻm|kiệt|tổ|khu phố|thôn|xóm|ấp|phường|xã|quận|huyện|thị xã|thị trấn|thành phố|tỉnh)\b[^\n]{0,80}/giu;
const ADMIN_UNIT_RE = /\b(?:phường|xã|quận|huyện|thị xã|thị trấn|thành phố|tỉnh)\s+[\p{L}\d]+(?:\s+[\p{L}\d]+){0,2}/giu;

/** Che thêm địa chỉ (số nhà, đường, phường, quận…) trước khi gửi AI. Che thừa còn hơn lọt địa chỉ khách. */
export function maskForAi(text: string): string {
  return mask(text).replace(ADDRESS_RE, '[địa chỉ]').replace(ADMIN_UNIT_RE, '[địa chỉ]');
}

/** Mã hội thoại dài hoặc có số điện thoại (WhatsApp, Zalo) thì hiện mã băm 6 ký tự cho người đọc. */
export function shortId(id: string): string {
  return id.length <= 12 && !/\d{9,}/.test(id) ? id : `#${createHash('sha1').update(id, 'utf8').digest('hex').slice(0, 6)}`;
}

export interface Turn {
  conversation: string;
  shop: string;
  platform: string;
  src: 'inbox' | 'comment';
  start: number;
  end: number;
  who: string;
  inShift: boolean;
  waitMin: number;
  rawWaitMin: number;
  firstOfDay: boolean;
  answered: boolean;
}

function insideShift(wh: WorkHours, t: number): boolean {
  const minuteOfDay = Math.floor((t - dayStart(t)) / MIN_MS);
  return (wh[dowOf(t)] ?? []).some(([s, e]) => s <= minuteOfDay && minuteOfDay < e);
}

type WorkHoursOf = (shop: string) => WorkHours;

function makeTurn(first: CsMsg, start: number, end: number, who: string, wh: WorkHours, seenDays: Set<string>): Turn {
  const day = dayKey(start);
  const firstOfDay = !seenDays.has(day);
  seenDays.add(day);
  return {
    conversation: first.conversation, shop: first.shop, platform: first.platform, src: first.src ?? 'inbox', start, end, who,
    inShift: insideShift(wh, start), waitMin: businessMs(start, end, wh) / MIN_MS, rawWaitMin: (end - start) / MIN_MS,
    firstOfDay, answered: who !== NOBODY_LABEL,
  };
}

/** Gom tin theo hội thoại (giữ thứ tự xuất hiện đầu tiên), mỗi hội thoại sắp theo giờ (ổn định). */
export function groupByConversation(msgs: CsMsg[]): Map<string, CsMsg[]> {
  const by = new Map<string, CsMsg[]>();
  for (const m of msgs) {
    const list = by.get(m.conversation);
    if (list) list.push(m);
    else by.set(m.conversation, [m]);
  }
  for (const list of by.values()) list.sort((a, b) => a.at - b.at);
  return by;
}

export function buildTurns(byConv: Map<string, CsMsg[]>, workHoursOf: WorkHoursOf, dataEnd: number): Turn[] {
  const turns: Turn[] = [];
  for (const msgs of byConv.values()) {
    const wh = workHoursOf(msgs[0]!.shop);
    let openAt: number | null = null;
    const seen = new Set<string>();
    for (const m of msgs) {
      if (m.sender === 'customer') {
        if (openAt === null) openAt = m.at;
        continue;
      }
      if (openAt === null) continue;
      turns.push(makeTurn(msgs[0]!, openAt, m.at, m.who, wh, seen));
      openAt = null;
    }
    if (openAt !== null) turns.push(makeTurn(msgs[0]!, openAt, dataEnd, NOBODY_LABEL, wh, seen));
  }
  return turns;
}

interface Bucket {
  turns: number;
  waits: number[];
  inTarget: number;
  scores: number[];
  firstWaits: number[];
  messages: number;
  convs: Set<string>;
  offShiftTurns: number;
}
const newBucket = (): Bucket => ({ turns: 0, waits: [], inTarget: 0, scores: [], firstWaits: [], messages: 0, convs: new Set(), offShiftTurns: 0 });

function addTurn(b: Bucket, t: Turn, cfg: CsConfig): void {
  b.turns++;
  b.convs.add(t.conversation);
  if (!t.inShift) b.offShiftTurns++;
  b.waits.push(t.waitMin);
  b.scores.push(speedScore(t.waitMin, cfg.targetMin, cfg.ceilingMin));
  if (t.waitMin <= cfg.targetMin) b.inTarget++;
  if (t.firstOfDay) b.firstWaits.push(t.waitMin);
}

export interface Measures {
  hoi_thoai: number;
  luot_tra_loi: number;
  tin_gui: number;
  luot_ngoai_gio_truc: number;
  phan_hoi_tb_phut: number | null;
  phan_hoi_trung_vi_phut: number | null;
  phan_hoi_p90_phut: number | null;
  phan_hoi_dau_trung_vi_phut: number | null;
  ti_le_dat_muc_tieu: number | null;
  diem_toc_do: number | null;
}

/** Số liệu doanh thu theo người hoặc theo ngày: đơn chốt (đơn nháp đã duyệt), tiền hàng sau giảm giá, chưa gồm phí giao hàng. */
export interface Sales {
  doanh_thu_vnd: number;
  so_don: number;
}

function finish(b: Bucket): Measures {
  return {
    hoi_thoai: b.convs.size, luot_tra_loi: b.turns, tin_gui: b.messages, luot_ngoai_gio_truc: b.offShiftTurns,
    phan_hoi_tb_phut: b.waits.length ? round1(b.waits.reduce((a, v) => a + v, 0) / b.waits.length) : null,
    phan_hoi_trung_vi_phut: median(b.waits), phan_hoi_p90_phut: p90(b.waits), phan_hoi_dau_trung_vi_phut: median(b.firstWaits),
    ti_le_dat_muc_tieu: pct(b.inTarget, b.turns),
    diem_toc_do: b.scores.length ? round1(b.scores.reduce((a, v) => a + v, 0) / b.scores.length) : null,
  };
}

export type Part = 'toc_do' | 'chat_luong' | 'doanh_thu';
export interface StaffMeasures extends Measures, Sales {
  diem_doanh_thu: number | null;
  ngay_co_lam: number;
  thanh_phan: Partial<Record<Part, number | null>>;
  diem_tong: number | null;
  chua_cham: Part[];
}

/** Điểm tổng = trung bình có trọng số của các phần có điểm; phần chưa chấm được thì bỏ ra và ghi rõ. */
export function composite(speed: number | null, quality: number | null | undefined, cfg: CsConfig = CS_CONFIG, revenue: number | null = null): { parts: Record<Part, number | null>; score: number | null; missing: Part[] } {
  const parts: Record<Part, number | null> = { toc_do: speed, chat_luong: quality ?? null, doanh_thu: revenue };
  const w: Record<Part, number> = { toc_do: cfg.weights.speed, chat_luong: cfg.weights.quality, doanh_thu: cfg.weights.revenue };
  const have = (Object.keys(parts) as Part[]).filter((k) => parts[k] !== null);
  const totalW = have.reduce((a, k) => a + w[k], 0);
  const score = totalW ? round1(have.reduce((a, k) => a + parts[k]! * w[k], 0) / totalW) : null;
  return { parts, score, missing: (Object.keys(parts) as Part[]).filter((k) => parts[k] === null) };
}

export interface MetricsInput {
  msgs: CsMsg[];
  /** Ngày đầu và ngày cuối của kỳ, YYYY-MM-DD theo giờ Việt Nam, tính cả ngày cuối */
  from: string;
  to: string;
  /**
   * Mốc sớm nhất được tính của từng gian (ms UTC): lúc botHub bắt đầu nhận tin trực tiếp của gian. Trước mốc này tin chỉ là lịch sử kéo về,
   * không biết ai đã trả lời ở đâu, nên không tính lượt, thời gian chờ hay chưa trả lời. Không đặt thì tính từ đầu kỳ.
   */
  startOf?: (shop: string) => number | null;
  /** Mốc tính thời gian chờ của khách chưa được trả lời; mặc định là tin mới nhất trong dữ liệu */
  dataEnd?: number;
  workHoursOf?: WorkHoursOf;
  config?: CsConfig;
  /** Điểm chất lượng theo người trả lời (0-100) */
  quality?: Record<string, number>;
  /** Đơn chốt: người duyệt (cùng mã `who` với tin nhân viên), lúc duyệt (ms UTC), tiền hàng (đ). Người gọi đã bỏ đơn trước mốc bắt đầu của gian. */
  orders?: { who: string; at: number; amount: number }[];
}

export interface MetricsResult {
  ky: { tu: string; den: string };
  theo_nhan_vien: Record<string, StaffMeasures>;
  /** Thứ tự hiện: người thật theo tên, rồi Trả lời trên sàn, rồi Bot */
  thu_tu: string[];
  theo_ngay: (Measures & Sales & { nhan_vien: string; ngay: string })[];
  theo_gio_nhan_vien: (Measures & { nhan_vien: string; gio: number })[];
  theo_gio_ca_nhom: { gio: number; khach_nhan: number; chua_tra_loi: number; phan_hoi_trung_vi_phut: number | null; ti_le_dat_muc_tieu: number | null }[];
  /** Bình luận công khai dưới bài viết mà chưa ai trả lời: đếm riêng, không tính vào lượt khách nhắn hay chưa trả lời (phần lớn là bình luận quảng cáo, thả tim, gắn thẻ bạn bè) */
  binh_luan_chua_tra_loi: number;
  chua_tra_loi: { hoi_thoai: string; ma_ngan: string; gian: string; tu: number; da_cho_phut: number }[];
  /** Để chọn mẫu: lượt trong kỳ và tin trong kỳ theo hội thoại */
  turns: Turn[];
  scoped: Map<string, CsMsg[]>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isPerson = (who: string): boolean => who !== BOT_LABEL && who !== PLATFORM_LABEL;

export function computeMetrics(input: MetricsInput): MetricsResult {
  const cfg = input.config ?? CS_CONFIG;
  const wh0 = defaultWorkHours(cfg);
  const workHoursOf: WorkHoursOf = input.workHoursOf ?? (() => wh0);
  const fromMs = Date.parse(`${input.from}T00:00:00+07:00`);
  const toMs = Date.parse(`${input.to}T00:00:00+07:00`) + 86_400_000;
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs <= fromMs) throw new Error('Kỳ chấm không hợp lệ');
  const inPeriod = (t: number, shop: string): boolean => t >= Math.max(fromMs, input.startOf?.(shop) ?? 0) && t < toMs;
  const dataEnd = input.dataEnd ?? input.msgs.reduce((m, x) => Math.max(m, x.at), 0);

  const byConv = groupByConversation(input.msgs);
  const periodTurns = buildTurns(byConv, workHoursOf, dataEnd).filter((t) => inPeriod(t.start, t.shop));
  const isOpenComment = (t: Turn): boolean => !t.answered && t.src === 'comment';
  const openComments = periodTurns.filter(isOpenComment).length;
  const turns = periodTurns.filter((t) => !isOpenComment(t));

  const perStaff = new Map<string, Bucket>();
  const perDay = new Map<string, Bucket>();
  const perHour = new Map<string, Bucket>();
  const teamHour = new Map<number, { khach: number; waits: number[]; inTarget: number; answered: number; none: number }>();
  const daysWorked = new Map<string, Set<string>>();
  const bucket = (m: Map<string, Bucket>, k: string): Bucket => {
    let b = m.get(k);
    if (!b) m.set(k, (b = newBucket()));
    return b;
  };
  const SEP = '\u0000';

  for (const t of turns) {
    const h = hourOf(t.start);
    const th = teamHour.get(h) ?? { khach: 0, waits: [], inTarget: 0, answered: 0, none: 0 };
    teamHour.set(h, th);
    th.khach++;
    if (!t.answered) {
      th.none++;
      continue;
    }
    th.answered++;
    th.waits.push(t.waitMin);
    if (t.waitMin <= cfg.targetMin) th.inTarget++;
    for (const b of [bucket(perStaff, t.who), bucket(perDay, t.who + SEP + dayKey(t.end)), bucket(perHour, t.who + SEP + hourOf(t.end))]) addTurn(b, t, cfg);
  }
  for (const m of input.msgs) {
    if (m.sender === 'customer' || !inPeriod(m.at, m.shop)) continue;
    const day = dayKey(m.at);
    const set = daysWorked.get(m.who) ?? new Set<string>();
    daysWorked.set(m.who, set.add(day));
    for (const b of [bucket(perStaff, m.who), bucket(perDay, m.who + SEP + day), bucket(perHour, m.who + SEP + hourOf(m.at))]) {
      b.messages++;
      b.convs.add(m.conversation);
    }
  }

  const people = [...perStaff.keys()].sort((a, b) => {
    const rank = (x: string): number => (x === PLATFORM_LABEL ? 1 : x === BOT_LABEL ? 2 : 0);
    return rank(a) - rank(b) || cmp(a, b);
  });
  const salesOf = new Map<string, Sales>();
  const salesDay = new Map<string, Sales>();
  const addSales = (m: Map<string, Sales>, k: string, amount: number): void => {
    const x = m.get(k) ?? { doanh_thu_vnd: 0, so_don: 0 };
    x.doanh_thu_vnd += amount;
    x.so_don++;
    m.set(k, x);
  };
  for (const o of input.orders ?? []) {
    if (o.at < fromMs || o.at >= toMs) continue;
    addSales(salesOf, o.who, o.amount);
    addSales(salesDay, o.who + SEP + dayKey(o.at), o.amount);
  }
  // Mốc so sánh = người bán nhiều nhất trong những người có trả lời kỳ này; kỳ không có đơn nào thì không chấm doanh thu
  const topRevenue = Math.max(0, ...people.filter(isPerson).map((w) => salesOf.get(w)?.doanh_thu_vnd ?? 0));
  const staffRows: Record<string, StaffMeasures> = {};
  for (const s of people) {
    const row = finish(perStaff.get(s)!);
    const sales = salesOf.get(s) ?? { doanh_thu_vnd: 0, so_don: 0 };
    const base = { ...row, ...sales, ngay_co_lam: daysWorked.get(s)?.size ?? 0 };
    if (!isPerson(s)) staffRows[s] = { ...base, diem_doanh_thu: null, thanh_phan: {}, diem_tong: null, chua_cham: [] };
    else {
      const revScore = topRevenue > 0 ? round1((100 * sales.doanh_thu_vnd) / topRevenue) : null;
      const c = composite(row.diem_toc_do, input.quality?.[s], cfg, revScore);
      staffRows[s] = { ...base, diem_doanh_thu: revScore, thanh_phan: c.parts, diem_tong: c.score, chua_cham: c.missing };
    }
  }

  const split = (k: string): [string, string] => {
    const i = k.indexOf(SEP);
    return [k.slice(0, i), k.slice(i + 1)];
  };
  // Ngày chỉ có đơn mà không có lượt trả lời vẫn hiện doanh thu
  for (const k of salesDay.keys()) if (!perDay.has(k)) perDay.set(k, newBucket());
  const theoNgay = [...perDay].map(([k, b]) => ({ s: split(k), b })).sort((x, y) => cmp(x.s[1], y.s[1]) || cmp(x.s[0], y.s[0]));
  const theoGio = [...perHour].map(([k, b]) => ({ s: split(k), b })).sort((x, y) => cmp(x.s[0], y.s[0]) || Number(x.s[1]) - Number(y.s[1]));
  const unanswered = turns.filter((t) => !t.answered).sort((a, b) => a.start - b.start);
  const scoped = new Map<string, CsMsg[]>();
  for (const [cid, msgs] of byConv) {
    const inP = msgs.filter((m) => inPeriod(m.at, m.shop));
    if (inP.length) scoped.set(cid, inP);
  }

  return {
    ky: { tu: input.from, den: input.to },
    theo_nhan_vien: staffRows,
    thu_tu: people,
    theo_ngay: theoNgay.map(({ s, b }) => ({ nhan_vien: s[0], ngay: s[1], ...finish(b), ...(salesDay.get(s[0] + SEP + s[1]) ?? { doanh_thu_vnd: 0, so_don: 0 }) })),
    theo_gio_nhan_vien: theoGio.map(({ s, b }) => ({ nhan_vien: s[0], gio: Number(s[1]), ...finish(b) })),
    theo_gio_ca_nhom: [...teamHour].sort((a, b) => a[0] - b[0]).map(([h, v]) => ({
      gio: h, khach_nhan: v.khach, chua_tra_loi: v.none, phan_hoi_trung_vi_phut: median(v.waits), ti_le_dat_muc_tieu: pct(v.inTarget, v.answered),
    })),
    binh_luan_chua_tra_loi: openComments,
    chua_tra_loi: unanswered.map((t) => ({ hoi_thoai: t.conversation, ma_ngan: shortId(t.conversation), gian: t.shop, tu: t.start, da_cho_phut: Math.round(t.rawWaitMin) })),
    turns,
    scoped,
  };
}

/**
 * Chọn hội thoại để chấm chất lượng, như script: 2 cái chờ lâu nhất, còn lại ngẫu nhiên nhưng cố định theo kỳ và theo người.
 * Chỉ lấy hội thoại có khách nhắn trong kỳ (tin gửi hàng loạt không ai đáp thì không có gì để chấm).
 * Script còn ưu tiên 2 hội thoại có đơn; chưa có nguồn đơn nên bỏ phần đó.
 */
export function pickSamples(m: Pick<MetricsResult, 'turns' | 'scoped' | 'ky'>, staff: string, n: number): string[] {
  const mine = [...m.scoped].filter(([, msgs]) => msgs.some((x) => x.who === staff) && msgs.some((x) => x.sender === 'customer')).map(([cid]) => cid);
  if (!mine.length) return [];
  const set = new Set(mine);
  const slow = m.turns.filter((t) => t.who === staff && set.has(t.conversation)).sort((a, b) => b.waitMin - a.waitMin);
  const chosen: string[] = [];
  for (const t of slow.slice(0, 2)) if (!chosen.includes(t.conversation)) chosen.push(t.conversation);
  const rest = mine.filter((c) => !chosen.includes(c)).sort(cmp);
  new PyRandom(m.ky.tu + m.ky.den + staff).shuffle(rest);
  return [...chosen, ...rest].slice(0, n);
}

const pad = (n: number): string => String(n).padStart(2, '0');
const vnParts = (t: number): { d: string; m: string; y: string; hh: string; mm: string } => {
  const k = dayKey(t);
  const h = hourOf(t);
  const mm = Math.floor((t - dayStart(t)) / MIN_MS) % 60;
  return { y: k.slice(0, 4), m: k.slice(5, 7), d: k.slice(8, 10), hh: pad(h), mm: pad(mm) };
};

const clip = (s: string, n: number): string => {
  const chars = [...s];
  return chars.length > n ? chars.slice(0, n).join('') : s;
};

/**
 * Hội thoại dạng văn bản để người hoặc AI chấm: 60 tin cuối, mỗi tin tối đa 500 ký tự, đã che số điện thoại, email.
 * `masker` thêm bước che (địa chỉ) cho AI; `speaker` đổi tên người nói (AI không cần biết tên nhân viên).
 */
export function transcript(
  msgs: CsMsg[],
  label: string,
  opts: { masker?: (s: string) => string; speaker?: (m: CsMsg) => string } = {},
): string {
  const masker = opts.masker ?? mask;
  const speaker = opts.speaker ?? ((m: CsMsg) => (m.sender === 'customer' ? 'Khách' : m.who));
  const f = vnParts(msgs[0]!.at);
  const lines = [`### ${label} · ${msgs[0]!.shop} · ${msgs[0]!.platform} · ${f.d}/${f.m}/${f.y}`, ''];
  for (const m of msgs.slice(-60)) {
    const p = vnParts(m.at);
    lines.push(`- [${p.d}/${p.m} ${p.hh}:${p.mm}] **${speaker(m)}:** ${clip(masker(m.text), 500).replace(/\n/g, ' ')}`);
  }
  return lines.join('\n') + '\n';
}
