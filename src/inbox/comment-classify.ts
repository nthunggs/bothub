// Nhận diện bình luận bằng hàm thuần (không đụng DB, không gọi Meta): spam (link ra ngoài, từ khoá của gian, đăng lặp nguyên văn)
// và bình luận chỉ tag bạn bè.
// Không ghi nội dung bình luận ra log.

export type SpamReason = 'link' | 'keyword' | 'repeat';

/** Cùng một người đăng nguyên văn từng này lần trong cửa sổ dưới đây (tính cả bình luận đang xét) thì coi là spam. */
export const REPEAT_LIMIT = 3;
export const REPEAT_WINDOW_MS = 24 * 3_600_000;
/** Bình luận ngắn hơn mức này (sau khi chuẩn hoá) không xét đăng lặp: "ok", "đẹp" đăng nhiều lần không phải spam. */
export const REPEAT_MIN_LENGTH = 5;
export const SPAM_KEYWORDS_MAX = 50;
export const SPAM_KEYWORD_MAX_LENGTH = 40;
export const SPAM_DOMAINS_MAX = 20;
export const SPAM_DOMAIN_MAX_LENGTH = 60;

/** Tên miền của Facebook, Instagram và Messenger (kể cả miền con): link tới đây không tính là link ngoài. */
const INTERNAL_HOSTS = ['facebook.com', 'fb.com', 'fb.me', 'fb.watch', 'm.me', 'messenger.com', 'instagram.com', 'instagr.am'];

/** Đuôi tên miền nhận ra khi bình luận viết trần ("abc.xyz/ship") không có http. Giữ ngắn để "1.5kg", "ok.ship" không bị bắt nhầm. */
const BARE_TLDS = 'com|net|org|info|biz|vn|xyz|top|site|online|shop|store|link|click|club|live|icu|ly|me|co|io|cc|tk|ml|ga|cf|gq|tv|app|vip|fun|pro|asia|us|uk';
const BARE_DOMAIN = new RegExp(`(?<![@\\w.-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${BARE_TLDS}))(?![a-z0-9-])(?:[/:?#]|\\b)`, 'gi');
const SCHEME_URL = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

const hostOf = (raw: string): string | null => {
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    return new URL(withScheme).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
};


/**
 * Đưa một tên miền người dùng gõ về dạng so sánh được: chữ thường, bỏ http(s)://, www., đường dẫn và cổng.
 * Không phải tên miền (thiếu dấu chấm, có ký tự lạ) thì null.
 */
export function normalizeDomain(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/:?#].*$/, '').replace(/\.$/, '');
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) ? host : null;
}

const matchesDomain = (host: string, domains: readonly string[]): boolean => domains.some((d) => host === d || host.endsWith(`.${d}`));
const isInternalHost = (host: string): boolean => matchesDomain(host, INTERNAL_HOSTS);

/**
 * Có đường link trỏ ra ngoài không (link http(s), www., hoặc tên miền trần có đuôi quen thuộc).
 * Facebook/Instagram/Messenger và các tên miền gian tự khai (`allowed`, kể cả miền con) không tính là link ngoài.
 */
export function hasExternalLink(text: string, allowed: readonly string[] = []): boolean {
  const hosts: string[] = [];
  for (const m of text.matchAll(SCHEME_URL)) {
    const h = hostOf(m[0]);
    if (h) hosts.push(h);
  }
  for (const m of text.matchAll(BARE_DOMAIN)) hosts.push(m[1]!.toLowerCase());
  const own = allowed.map(normalizeDomain).filter((d): d is string => d !== null);
  return hosts.some((h) => !isInternalHost(h) && !matchesDomain(h, own));
}

/** Chuẩn hoá để so khớp: chữ thường, bỏ dấu tiếng Việt (đ → d), gộp khoảng trắng. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Bình luận có chứa một cụm trong danh sách từ khoá không (so không phân biệt hoa thường và dấu). */
export function matchesKeyword(text: string, keywords: readonly string[]): boolean {
  const body = foldText(text);
  return keywords.some((k) => {
    const f = foldText(k);
    return f !== '' && body.includes(f);
  });
}

/** Khoá so sánh "nguyên văn": chữ thường, gộp khoảng trắng, giữ dấu. Phải khớp biểu thức SQL đếm bình luận trùng ở comment-hide.ts. */
export const repeatKey = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

export const isRepeatEligible = (text: string): boolean => repeatKey(text).length >= REPEAT_MIN_LENGTH;

/**
 * Lý do coi là spam, theo thứ tự link → từ khoá → đăng lặp; null nếu không phải.
 * `sameTextCount` = số bình luận cùng nguyên văn của cùng người trong 24 giờ, đã tính bình luận đang xét.
 * `allowedDomains` = tên miền của chính gian (web bán hàng…), link tới đó không tính là spam.
 */
export function spamReason(text: string, keywords: readonly string[], sameTextCount: number, allowedDomains: readonly string[] = []): SpamReason | null {
  if (hasExternalLink(text, allowedDomains)) return 'link';
  if (matchesKeyword(text, keywords)) return 'keyword';
  if (isRepeatEligible(text) && sameTextCount >= REPEAT_LIMIT) return 'repeat';
  return null;
}

/** Một tag trong bình luận theo Graph API (message_tags): vị trí và độ dài tính theo đơn vị UTF-16 của `message`. */
export interface CommentTag {
  offset: number;
  length: number;
  name: string;
}

/** Bình luận dài hơn mức này chắc chắn có nội dung ngoài tag: khỏi hỏi Meta. */
export const TAG_ONLY_MAX_LENGTH = 300;

/**
 * Bình luận chỉ gồm tag bạn bè: có ít nhất một tag, và sau khi cắt hết các đoạn tag thì không còn chữ hay số nào
 * (biểu tượng cảm xúc, dấu câu, khoảng trắng thì cho qua). Tag có vị trí không khớp tên trong câu thì coi là không chắc → false.
 */
export function isTagOnly(message: string, tags: readonly CommentTag[]): boolean {
  if (!tags.length) return false;
  let rest = message;
  let cutFrom = Infinity;
  // Cắt từ cuối về đầu để vị trí các tag trước không lệch; tag chồng lên nhau thì không chắc
  for (const t of [...tags].sort((a, b) => b.offset - a.offset)) {
    if (!Number.isInteger(t.offset) || !Number.isInteger(t.length) || t.offset < 0 || t.length <= 0 || t.offset + t.length > cutFrom) return false;
    if (message.slice(t.offset, t.offset + t.length) !== t.name) return false;
    rest = rest.slice(0, t.offset) + rest.slice(t.offset + t.length);
    cutFrom = t.offset;
  }
  return !/[\p{L}\p{N}]/u.test(rest);
}
