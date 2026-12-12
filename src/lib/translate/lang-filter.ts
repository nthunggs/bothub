// Lọc ngôn ngữ trên máy trước khi gọi AI dịch: tin tiếng Việt (có dấu hay không dấu), tin quá ngắn, chỉ số, emoji, link thì không tốn lượt AI.
// Chỉ dùng để quyết định có gọi AI hay không; AI vẫn là bên nhận ra ngôn ngữ thật. Nghiêng về "không gọi" khi chưa chắc là tiếng nước ngoài.

export type LangVerdict =
  /** Không có chữ đáng dịch (rỗng, số, emoji, link, quá ngắn, mã sản phẩm) */
  | { kind: 'skip' }
  | { kind: 'vi' }
  | { kind: 'foreign'; script: 'latin' | 'han' | 'hangul' | 'kana' | 'thai' | 'cyrillic' | 'arabic' | 'other' };

const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const MENTION_RE = /[@#]\S+/g;
/** Mã chứa chữ số (SKU-123, 500ml, 0901…) không phải lời nói */
const CODE_RE = /[\p{L}\d-]*\d[\p{L}\d-]*/gu;
/** Từ tiếng Việt không dấu không bao giờ là tiếng nước ngoài phổ biến: một từ là đủ kết luận */
const VI_STRONG_WORDS = new Set(['khong', 'ko', 'duoc', 'dc', 'nhe', 'nhieu', 'minh', 'voi', 'cua', 'nhung', 'roi', 'vay', 'nhi', 'vang', 'hang', 'cam', 'nha', 'bao', 'oi']);
/** Mọi chữ cái Latin dùng trong tiếng Việt, kể cả khối Latin mở rộng bổ sung (ạ ả ấ ầ…) */
const VI_STRONG_RE = /[ơưăđạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const VI_WEAK_RE = /[àáãâèéêìíòóõôùúýĩũ]/i;

/** Từ trùng chữ với tiếng nước ngoài phổ biến, bỏ khỏi bảng trên nếu có lỡ ghi */
const AMBIGUOUS = new Set(['ma', 'co', 'da', 'do', 'to', 'di', 'la', 'con', 'can', 'me', 'no', 'an', 'the', 'ba', 'bay', 'ne', 'ha', 'nam', 'hai', 'tam', 'sau', 'ra', 'bon', 'den', 'tu', 'sang', 'tren', 'chi', 'moi', 'day', 'so', 've', 'it', 'bi', 'o', 'hay', 'mai', 'van', 'dat', 'don', 'luc', 'nen', 'ten', 'muoi', 'cap', 'ban']);

/**
 * Từ tiếng Việt thường gặp trong chat bán hàng, viết không dấu. Không đưa vào từ trùng chữ với tiếng nước ngoài phổ biến
 * (can, to, me, no, the, do, an, la, con, di, ma, co, da, ba, nam, hai, sang, chi, ban...): từ đó không phải bằng chứng tiếng Việt.
 */
const VI_WORDS = new Set((
  'khong ko hong hok dc duoc rat qua lam hon nhieu gia tien mua oi nhe nha nhi nhen vang roi xong het hang san pham ' +
  'minh em anh chi chung nao gi sao vay thi voi cua tai trong ngoai tren duoi truoc sau luc khi hom ngay mai nua lai van cung dang se nen phai can muon biet xem ' +
  'dat lay gui giao nhan doi tra lien dia chi sdt dien thoai ten don cam xin chao tam biet giup hoi tu van thanh toan chuyen khoan ' +
  'mau cao thap lon nho dep tot xau moi tang giam khuyen mai uu dai bao hanh phi thang tuan gio phut sang chieu toi trua dem ' +
  'mot hai ba bon sau bay tam chin muoi tram nghin ngan trieu ' +
  'hen day kia nay dau luon nhanh cham dung khac giong tuong den ve len xuong vao ' +
  'bac chi thay toi tui cac cho nhung hay hoac neu thoi duoc bi o dau ' +
  'nhu bao gio dau tien'
).split(/\s+/).filter((w) => w.length >= 2 && !AMBIGUOUS.has(w)));

/** Từ dùng cả trong chat tiếng Việt lẫn tiếng nước ngoài (tên app, thuật ngữ bán hàng): không tính vào tỉ lệ */
const NEUTRAL = new Set(['ok', 'oke', 'okie', 'okela', 'shop', 'ship', 'size', 'sale', 'inbox', 'ib', 'fb', 'zalo', 'free', 'freeship', 'cod', 'sp', 'pm', 'vnd', 'vnđ', 'kg', 'cm', 'ml', 'xl', 'xxl', 'combo', 'voucher', 'code', 'fanpage', 'page', 'lazada', 'shopee', 'tiktok', 'facebook', 'messenger', 'whatsapp', 'zalo', 'alo', 'hi']);

function stripMarks(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

interface ScriptCounts { han: number; hangul: number; kana: number; thai: number; cyrillic: number; arabic: number; other: number; latin: number }

function countScripts(s: string): ScriptCounts {
  const c: ScriptCounts = { han: 0, hangul: 0, kana: 0, thai: 0, cyrillic: 0, arabic: 0, other: 0, latin: 0 };
  for (const ch of s) {
    if (/\p{Script=Latin}/u.test(ch)) c.latin += 1;
    else if (/\p{Script=Han}/u.test(ch)) c.han += 1;
    else if (/\p{Script=Hangul}/u.test(ch)) c.hangul += 1;
    else if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch)) c.kana += 1;
    else if (/\p{Script=Thai}/u.test(ch)) c.thai += 1;
    else if (/\p{Script=Cyrillic}/u.test(ch)) c.cyrillic += 1;
    else if (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(ch)) c.arabic += 1;
    else if (/\p{L}/u.test(ch)) c.other += 1;
  }
  return c;
}

/** Phân loại một tin chữ: bỏ qua, tiếng Việt, hay tiếng nước ngoài (cần AI dịch) */
export function classifyText(raw: string): LangVerdict {
  const text = raw.normalize('NFC').replace(URL_RE, ' ').replace(MENTION_RE, ' ').replace(CODE_RE, ' ');
  const sc = countScripts(text);
  const nonLatin: Exclude<LangVerdict, { kind: 'skip' | 'vi' }>['script'][] = [];
  const order: [keyof ScriptCounts, Exclude<LangVerdict, { kind: 'skip' | 'vi' }>['script']][] = [['kana', 'kana'], ['hangul', 'hangul'], ['thai', 'thai'], ['cyrillic', 'cyrillic'], ['arabic', 'arabic'], ['han', 'han'], ['other', 'other']];
  let top: { n: number; script: Exclude<LangVerdict, { kind: 'skip' | 'vi' }>['script'] } | null = null;
  for (const [k, script] of order) {
    if (sc[k] > (top?.n ?? 0)) top = { n: sc[k], script };
    if (sc[k] > 0) nonLatin.push(script);
  }
  const nonLatinTotal = sc.han + sc.hangul + sc.kana + sc.thai + sc.cyrillic + sc.arabic + sc.other;
  // Tiếng Việt không dùng các chữ viết này: hai ký tự trở lên là tin nước ngoài
  if (top && nonLatinTotal >= 2 && nonLatinTotal >= sc.latin * 0.3) return { kind: 'foreign', script: top.script };
  if (sc.latin < 2) return { kind: 'skip' };

  if (VI_STRONG_RE.test(text)) return { kind: 'vi' };
  const words = text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  const real = words.filter((w) => !NEUTRAL.has(stripMarks(w)));
  // Không có từ nào đủ 3 chữ (mã, viết tắt, "XL", "k"): không đáng gọi AI
  if (!real.some((w) => [...w].length >= 3)) return { kind: 'skip' };
  const hitWords = real.map(stripMarks).filter((w) => VI_WORDS.has(w));
  const hits = hitWords.length;
  const strongHit = hitWords.some((w) => VI_STRONG_WORDS.has(w));
  const weak = VI_WEAK_RE.test(text);
  // Dấu nhẹ (à, ô, ó…) cũng có ở tiếng Pháp, Bồ Đào Nha: cần thêm một từ tiếng Việt mới tính
  if (weak && hits >= 1) return { kind: 'vi' };
  if (real.length === 0) return { kind: 'skip' };
  if (hits >= 1 && (strongHit || hits >= 2 || hits / real.length >= 0.25)) return { kind: 'vi' };
  return { kind: 'foreign', script: 'latin' };
}

/** Có cần gọi AI để dịch tin khách sang tiếng Việt không */
export const needsInboundTranslation = (text: string): boolean => classifyText(text).kind === 'foreign';
