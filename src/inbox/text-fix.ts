// Tự sửa câu chữ tin nhân viên gõ, ngay trước khi gửi khách (Cài đặt > Công cụ > Tự sửa câu chữ; bật theo từng gian):
// đổi từ gõ tắt theo danh sách của Quản trị, viết hoa chữ đầu câu, thêm dấu chấm cuối tin. Chỉ là quy tắc, không gọi AI.
// Không đụng tới link, email, số điện thoại, mã có chữ số, từ đã có chữ hoa ở giữa (iPhone), và tin kết bằng dấu câu hay biểu tượng.
import { z } from 'zod';

export interface FixWord {
  /** Từ gõ tắt, không phân biệt hoa thường ("ko") */
  from: string;
  /** Chữ thay vào ("không") */
  to: string;
}

export const FIX_WORDS_MAX = 200;

export const fixWordsSchema = z
  .array(
    z.object({
      from: z.string().trim().min(1, 'Từ gõ tắt đang trống').max(20, 'Từ gõ tắt tối đa 20 ký tự').regex(/^[\p{L}\p{N}]+$/u, 'Từ gõ tắt chỉ gồm chữ và số, viết liền'),
      to: z.string().trim().min(1, 'Chữ thay vào đang trống').max(60, 'Chữ thay vào tối đa 60 ký tự').regex(/^[^\n]+$/u, 'Chữ thay vào chỉ một dòng'),
    }),
  )
  .max(FIX_WORDS_MAX, `Tối đa ${FIX_WORDS_MAX} từ gõ tắt`)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    for (const w of list) {
      const k = keyOf(w.from);
      if (seen.has(k)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Từ gõ tắt "${w.from}" bị lặp` });
      seen.add(k);
    }
  });

/** Danh sách ban đầu, dùng tới khi Quản trị lưu danh sách riêng. Chỉ gồm từ ít nhầm nghĩa ("dc" có thể là "được" hoặc "địa chỉ" nên không có sẵn). */
export const DEFAULT_FIX_WORDS: FixWord[] = [
  { from: 'ko', to: 'không' },
  { from: 'đc', to: 'được' },
  { from: 'sp', to: 'sản phẩm' },
  { from: 'sdt', to: 'số điện thoại' },
  { from: 'sđt', to: 'số điện thoại' },
  { from: 'vs', to: 'với' },
];

const keyOf = (s: string): string => s.normalize('NFC').toLocaleLowerCase('vi-VN');
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const upperFirst = (s: string): string => s.charAt(0).toLocaleUpperCase('vi-VN') + s.slice(1);

// Đoạn giữ nguyên: link (có hoặc không có http), email
const PROTECTED_RE = /https?:\/\/\S+|www\.\S+|[^\s@]+@[^\s@]+\.[^\s@]+|(?:[\p{L}\p{N}-]+\.)+(?:vn|com|net|org|io|me|app|shop|store|info|asia|co)(?:\/\S*)?/giu;
// Chỗ giữ: hai ký tự vùng riêng bọc số thứ tự, không phải chữ nên các quy tắc bên dưới bỏ qua
const HOLD_RE = /(\d+)/g;

/** Đổi từ gõ tắt đứng riêng (không dính chữ, số, hay nằm trong mã như sp-01, a/b, sp.vn). */
function expandWords(text: string, words: FixWord[]): string {
  const map = new Map(words.map((w) => [keyOf(w.from), w.to]));
  if (!map.size) return text;
  const alt = [...map.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  const re = new RegExp(`(?<![\\p{L}\\p{N}_@/.\\-])(?:${alt})(?![\\p{L}\\p{N}_@/\\-]|\\.[\\p{L}\\p{N}])`, 'giu');
  return text.replace(re, (m) => map.get(keyOf(m)) ?? m);
}

// Đầu câu: đầu tin, đầu dòng, hoặc sau . ! ? (không phải dấu ba chấm) rồi khoảng trắng; bỏ qua gạch đầu dòng, ngoặc, nháy mở
const SENTENCE_START_RE = /(^|\n|(?<!\.)[.!?]\s+)([\s"'“‘(\[•*+–—-]*)(\p{Ll}[\p{L}\p{N}]*)/gu;

function capitalizeSentences(text: string): string {
  return text.replace(SENTENCE_START_RE, (m, lead: string, skip: string, word: string) =>
    // Từ có chữ số (mã hàng) hoặc đã có chữ hoa ở giữa (iPhone): giữ nguyên
    /[\p{Lu}\p{N}]/u.test(word) ? m : lead + skip + upperFirst(word),
  );
}

/** Thêm dấu chấm khi tin kết bằng một từ thường (không phải số, mã, link, dấu câu, biểu tượng, mặt cười gõ bằng ký tự). */
function endWithPeriod(text: string): string {
  const body = text.trimEnd();
  const last = body.split(/\s+/).at(-1) ?? '';
  return /^[\p{L}\p{N}][\p{L}\p{N}'’/-]*\p{L}$|^\p{L}$/u.test(last) ? `${body}.` : body;
}

/** Tin nhân viên gõ sau khi sửa. Chạy lại trên kết quả thì không đổi gì thêm. */
export function fixStaffText(text: string, words: FixWord[] = DEFAULT_FIX_WORDS): string {
  const src = text.normalize('NFC');
  if (!src.trim() || /[]/.test(src)) return text;
  const held: string[] = [];
  const masked = src.replace(PROTECTED_RE, (m) => {
    held.push(m);
    return `${held.length - 1}`;
  });
  const fixed = endWithPeriod(capitalizeSentences(expandWords(masked, words)));
  return fixed.replace(HOLD_RE, (_m, i: string) => held[Number(i)] ?? '');
}
