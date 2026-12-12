// Lưới chặn trước khi dùng câu trả lời của AI: giá, câu cấm, độ dài, độ chắc.
import type { AiReply, GuardResult, KbItem } from '../shared/types.js';
import { HARD_BANNED_EN, REQUIRED_DISCLAIMER_EN_RE, type ReplyLang } from '../lib/translate/bot-language.js';

export const MAX_REPLY_CHARS = 600;
const MIN_PRICE = 10_000;

/** Câu cấm cứng, luôn áp dụng dù sổ tay có hay không. */
export const HARD_BANNED = [
  'điều trị', 'đặc trị', 'trị bệnh', 'chữa', 'khỏi bệnh', 'phòng bệnh', 'ngăn ngừa bệnh', 'thuốc', 'tiểu đường', 'ung thư', 'huyết áp',
  'giảm cân cấp tốc', 'giá đại lý', 'giá sỉ', 'giá buôn', 'chiết khấu', 'ưu đãi cho đại lý',
];

// Số điện thoại VN: 0xxxxxxxxx (9-11 số), +84/84..., hoặc nhóm 0901.234.567 / 0901 234 567
const PHONE_RES = [
  /(?<![\d.,])(?:\+?84|0)\d{8,10}(?!\d)/g,
  /(?<![\d.,])(?:\+?84|0)\d{2,3}[\s.\-]\d{3}[\s.\-]\d{3,4}(?!\d)/g,
];

/** Rút các mức giá (>= 10.000): 450.000đ, 450k, 2.390k, 450 nghìn, 1,2 triệu, 2tr390, 2 390 000đ, 2390000... Số điện thoại không tính. */
export function extractPrices(text: string): number[] {
  const found = new Set<number>();
  let work = text.normalize('NFC').toLowerCase();
  const add = (n: number) => {
    if (Number.isFinite(n) && n >= MIN_PRICE) found.add(Math.round(n));
  };
  // Quét một mẫu rồi xoá phần đã khớp để mẫu sau không đọc lại (vd "2.390k" không bị đọc thêm là 2,39k)
  const scan = (re: RegExp, fn?: (m: RegExpMatchArray) => void) => {
    const hits = [...work.matchAll(re)];
    for (const m of hits) fn?.(m);
    work = work.replace(re, ' ');
  };
  const dec = (s: string) => Number(s.replace(',', '.'));
  const digits = (s: string) => Number(s.replace(/[^\d]/g, ''));

  for (const re of PHONE_RES) scan(re);
  // 2.390k, 1.290k = nghìn có dấu chấm ngăn cách, nhân 1000
  scan(/(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+)\s*k(?![\p{L}\d])/gu, (m) => add(digits(m[1]!) * 1000));
  // 2tr390, 2tr5, 1tr2: phần lẻ viết liền sau "tr" là trăm/chục/nghìn
  scan(/(?<![\d.,])(\d+)\s*(?:triệu|tr)(\d{1,3})(?!\d)/gu, (m) => add(Number(m[1]) * 1_000_000 + Number(m[2]) * 10 ** (6 - m[2]!.length)));
  // 1.250.000, 1,250,000, 2 390 000 (nhóm 3 số ngăn bằng chấm, phẩy hoặc cách), có đơn vị hay không đều tính
  scan(/(?<![\d.,])\d{1,3}(?:[.,]\d{3})+(?![\d]|[.,]\d)/g, (m) => add(digits(m[0])));
  scan(/(?<![\d.,])\d{1,3}(?:[ \u00a0]\d{3})+(?![\d]|[.,]\d)/g, (m) => add(digits(m[0])));
  // 450 nghìn, 450 ngàn, 450ng
  scan(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(?:nghìn|nghin|ngàn|ngan|ng)(?![\p{L}])/gu, (m) => add(dec(m[1]!) * 1000));
  // 450k, 1,2k
  scan(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*k(?![\p{L}\d])/gu, (m) => add(dec(m[1]!) * 1000));
  // 1.2 million, 450 thousand (câu trả lời tiếng Anh)
  scan(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*million(?![\p{L}])/gu, (m) => add(dec(m[1]!) * 1_000_000));
  scan(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*thousand(?![\p{L}])/gu, (m) => add(dec(m[1]!) * 1000));
  // 2 triệu, 1,2 triệu, 1.5tr
  scan(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(?:triệu|tr)(?![\p{L}])/gu, (m) => add(dec(m[1]!) * 1_000_000));
  // 45000đ / 450000 vnd (số liền có đơn vị)
  scan(/(?<![\p{L}\d.,])(\d{5,})\s*(?:đ|₫|vnđ|vnd)(?![\p{L}])/gu, (m) => add(Number(m[1])));
  // 2390000 (số liền từ 6 chữ số, đã loại số điện thoại)
  scan(/(?<![\p{L}\d.,])(\d{6,})(?!\d)/gu, (m) => add(Number(m[1])));
  return [...found];
}

/** Bỏ dấu tiếng Việt để so khớp cả khi khách/AI gõ không dấu. */
function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
}

function containsPhrase(text: string, phrase: string): boolean {
  const p = phrase.normalize('NFC').toLowerCase().trim();
  if (!p) return false;
  const t = text.normalize('NFC').toLowerCase();
  const wordRe = (x: string) => new RegExp(`(?<![\\p{L}\\p{N}])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'u');
  // Giữ dấu để "chữa" không dính "chưa"; ranh giới theo chữ cái Unicode
  if (wordRe(p).test(t)) return true;
  // Cụm từ 2 chữ trở lên: so thêm bản bỏ dấu (người gõ "gia dai ly"). Từ đơn thì không, vì "chưa" và "chữa" cùng thành "chua".
  return /\s/.test(p) && wordRe(stripDiacritics(p)).test(stripDiacritics(t));
}

/** Cụm cấm tìm thấy trong text (cứng + từ sổ tay). */
/**
 * Câu khuyến cáo bắt buộc khi nói công dụng thực phẩm bảo vệ sức khỏe, thực phẩm bổ sung (NĐ 15/2018, chính sách TikTok Shop).
 * Câu này có chữ "thuốc" nên được bỏ ra trước khi dò câu cấm; chữ "thuốc" ở chỗ khác vẫn bị chặn.
 */
const REQUIRED_DISCLAIMER_RE = /(thực phẩm|sản phẩm)(\s+này)?\s+không\s+phải\s+là\s+thuốc\s+và\s+không\s+có\s+tác\s+dụng\s+thay\s+thế\s+thuốc\s+chữa\s+bệnh\.?/giu;

export function findBanned(text: string, kbBanned: string[] = [], lang: ReplyLang = 'vi'): string[] {
  const checked = text.normalize('NFC').replace(REQUIRED_DISCLAIMER_RE, ' ');
  if (lang === 'en') return [...HARD_BANNED, ...HARD_BANNED_EN, ...kbBanned].filter((p) => containsPhrase(checked.replace(REQUIRED_DISCLAIMER_EN_RE, ' '), p));
  return [...HARD_BANNED, ...kbBanned].filter((p) => containsPhrase(checked, p));
}

/** Gom từ khoá của các dòng sổ tay mục "banned" (dòng không có từ khoá thì dùng tiêu đề). */
export function bannedPhrasesFromKb(items: KbItem[]): string[] {
  return items
    .filter((i) => i.section === 'banned' && i.status === 'active')
    .flatMap((i) => (i.keywords.length ? i.keywords : [i.title]));
}

export interface GuardContext {
  /** Giá (VND) mà công cụ tra giá đã trả trong lượt này */
  toolPrices: number[];
  bannedPhrases: string[];
  /** Số tiền có sẵn trong sổ tay (phí ship, ngưỡng miễn phí ship, mức đổi trả…): bot được nhắc mà không cần tra công cụ */
  kbAmounts?: number[];
  /** Ngôn ngữ của câu trả lời khi bot trả lời theo ngôn ngữ khách (mặc định tiếng Việt, như cũ) */
  lang?: ReplyLang;
}

/** Số tiền nêu trong sổ tay của bot (mọi mục đang dùng trừ câu cấm), cùng quy tắc với bot tư vấn và tạo đơn. */
export function amountsFromKb(items: KbItem[]): number[] {
  return [...new Set(items.filter((i) => i.status === 'active' && i.section !== 'banned').flatMap((i) => extractPrices(i.body)))];
}

/** Giá nêu trong một đoạn chữ phải nằm trong gia_nhac_toi và khớp giá công cụ (số tiền của sổ tay không tính) */
function priceReasonsOf(text: string, reply: AiReply, ctx: GuardContext): string[] {
  const reasons: string[] = [];
  const claimed = new Set(reply.gia_nhac_toi.map((g) => g.gia_vnd));
  const tool = new Set(ctx.toolPrices);
  const known = new Set(ctx.kbAmounts ?? []);
  for (const price of extractPrices(text)) {
    // Số tiền của chính sách trong sổ tay không phải giá sản phẩm: không đòi tra công cụ (trừ khi AI khai nó là giá, lúc đó vẫn so với công cụ)
    if (known.has(price) && !claimed.has(price)) continue;
    if (!claimed.has(price)) reasons.push(`giá ${price} trong câu không có trong gia_nhac_toi`);
    else if (!tool.has(price)) reasons.push(`giá ${price} không khớp giá công cụ tra được`);
  }
  return reasons;
}

/** Kiểm giá trên bản dịch ngược tiếng Việt của câu bằng ngôn ngữ khác: giá viết kiểu chữ nước ngoài (vd "万") mà bộ dò giá không đọc được thì lộ ra ở bản dịch */
export const translatedPriceReasons = (translated: string, reply: AiReply, ctx: GuardContext): string[] => priceReasonsOf(translated, reply, ctx);

export function checkReply(reply: AiReply, ctx: GuardContext): GuardResult {
  const reasons: string[] = priceReasonsOf(reply.tra_loi, reply, ctx);
  const tool = new Set(ctx.toolPrices);
  for (const g of reply.gia_nhac_toi) {
    if (!tool.has(g.gia_vnd)) reasons.push(`giá ${g.gia_vnd} (gia_nhac_toi) không khớp giá công cụ tra được`);
  }
  for (const b of findBanned(reply.tra_loi, ctx.bannedPhrases, ctx.lang)) reasons.push(`có câu cấm: "${b}"`);
  if (reply.tra_loi.length > MAX_REPLY_CHARS) reasons.push(`câu trả lời dài ${reply.tra_loi.length} ký tự, tối đa ${MAX_REPLY_CHARS}`);
  if (!reply.tra_loi.trim()) reasons.push('câu trả lời rỗng');
  if (reply.do_chac === 'thap') reasons.push('độ chắc thấp');
  if (reply.can_nhan_vien) reasons.push('AI đề nghị chuyển nhân viên');
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/** Một sản phẩm công cụ đã trả trong lượt, kèm còn hay hết (để kiểm bot có gợi ý món đã hết không) */
export interface StockSeen {
  title: string;
  price_vnd: number | null;
  /** true = còn (hoặc không theo dõi tồn), false = hết */
  inStock: boolean;
}

/** Nhãn còn hay hết đưa cho AI kèm mỗi sản phẩm công cụ trả */
export const stockLabel = (stock: number | null): 'còn' | 'hết' | 'không rõ' => (stock === null ? 'không rõ' : stock > 0 ? 'còn' : 'hết');

/** Ghi chú kèm kết quả có sản phẩm đã hết: AI không được tự gợi ý các sản phẩm đó */
/**
 * Dặn kèm mọi kết quả tra giá, tồn kho: "không thấy trong kết quả" khác với "hết hàng". Bot từng báo khách hết hàng chỉ vì lượt tra không ra đúng sản phẩm
 * (tên gõ khác thứ tự, hoặc danh sách chỉ hiện vài món đầu).
 */
export const NOT_FOUND_NOTE = 'Kết quả chỉ gồm vài món khớp tên vừa tra. Sản phẩm khách hỏi KHÔNG nằm trong ket_qua thì chưa biết còn hay hết: tra lại bằng tên đầy đủ hơn (tên hãng kèm tên sản phẩm) hoặc tên khác; vẫn không thấy thì nói chưa tìm thấy sản phẩm đó và đặt can_nhan_vien=true. Chỉ được nói "hết hàng", "không còn hàng" khi thấy đúng sản phẩm đó trong ket_qua với con_hang="hết".';
export const OUT_OF_STOCK_NOTE = 'Sản phẩm con_hang="hết" không được gợi ý cho khách. Chỉ nhắc tới khi khách hỏi đúng sản phẩm đó, và phải nói rõ là đang hết hàng rồi gợi ý sản phẩm cùng loại còn hàng.';

/** Câu trả lời có nói rõ là hết hàng (bot báo hết cho khách hỏi đích danh thì không tính là gợi ý món hết) */
const SAYS_OUT_OF_STOCK = /hết hàng|tạm hết|đã hết|đang hết|hết rồi|hết vị|hết size|hết mất|không còn|chưa có hàng|chưa về hàng/iu;

/**
 * Kiểm câu trả lời có đưa giá của sản phẩm đã hết hàng mà không nói là hết không (chốt 06/12/2026: mọi câu hỏi, bot chỉ
 * tư vấn sản phẩm còn hàng). Giá trong câu chỉ khớp sản phẩm đã hết (không trùng giá sản phẩm còn hàng nào công cụ trả trong lượt)
 * và câu không có chữ báo hết thì trả lý do. Dùng chung cho hai bot.
 */
export function stockIssues(replyText: string, claimed: number[], seen: StockSeen[]): string[] {
  if (SAYS_OUT_OF_STOCK.test(replyText)) return [];
  const inStockPrices = new Set(seen.filter((s) => s.inStock && s.price_vnd !== null).map((s) => s.price_vnd));
  const mentioned = new Set([...extractPrices(replyText), ...claimed]);
  const names = new Set<string>();
  for (const s of seen) {
    if (s.inStock || s.price_vnd === null || inStockPrices.has(s.price_vnd) || !mentioned.has(s.price_vnd)) continue;
    names.add(s.title);
  }
  return [...names].slice(0, 3).map((n) => `bot nêu giá sản phẩm đã hết hàng mà không báo hết: ${n}`);
}
