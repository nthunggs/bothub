// Nhận ra số điện thoại Việt Nam và email trong tin khách để tô nổi. Bản gốc ở src/server/pk-conversation/contact-detect.ts; hai file phải giống nhau từng dòng code (test/pk-conversation.test.ts kiểm).

export interface Found {
  kind: 'phone' | 'email';
  start: number;
  end: number;
  /** Số dạng 0xxxxxxxxx hoặc email viết thường */
  value: string;
}

const MOBILE = /^0[35789]\d{8}$/;
const LANDLINE = /^02\d{9}$/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= '0' && ch <= '9';
const isWordChar = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** Số điện thoại: 0xx, 84xx hoặc +84xx, cho phép một dấu cách, chấm hay gạch giữa các chữ số; không nằm trong dãy số dài hơn. */
export function findPhones(text: string): Found[] {
  const out: Found[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const startsHere = (ch === '+' && text.startsWith('+84', i)) || ch === '0' || (ch === '8' && text.startsWith('84', i));
    if (!startsHere || isWordChar(text[i - 1]) || text[i - 1] === '+') {
      i++;
      continue;
    }
    // Gom chữ số (cho phép một dấu ngăn giữa hai chữ số), tối đa 13 chữ số
    const digits: { d: string; at: number }[] = [];
    let j = ch === '+' ? i + 1 : i;
    while (j < text.length && digits.length < 13) {
      const c = text[j]!;
      if (isDigit(c)) {
        digits.push({ d: c, at: j });
        j++;
      } else if ((c === ' ' || c === '.' || c === '-') && digits.length > 0 && isDigit(text[j + 1])) j++;
      else break;
    }
    const raw = digits.map((x) => x.d).join('');
    const intl = ch === '+' || raw.startsWith('84') && ch === '8';
    const norm = intl ? `0${raw.slice(2)}` : raw;
    let used = 0;
    if (MOBILE.test(norm.slice(0, 10)) && norm.length >= 10) used = 10;
    else if (LANDLINE.test(norm.slice(0, 11)) && norm.length >= 11) used = 11;
    if (used > 0) {
      const count = intl ? used + 1 : used; // số chữ số đã dùng trong chuỗi gốc
      const last = digits[count - 1]!.at;
      if (!isDigit(text[last + 1])) {
        out.push({ kind: 'phone', start: ch === '+' ? i : digits[0]!.at, end: last + 1, value: norm.slice(0, used) });
        i = last + 1;
        continue;
      }
    }
    i++;
  }
  return out;
}

export function findEmails(text: string): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(EMAIL)) {
    const trimmed = m[0].replace(/[.-]+$/, '');
    out.push({ kind: 'email', start: m.index!, end: m.index! + trimmed.length, value: trimmed.toLowerCase() });
  }
  return out;
}

/** Mọi số điện thoại và email trong đoạn chữ, theo thứ tự xuất hiện. */
export function findContacts(text: string): Found[] {
  return [...findPhones(text), ...findEmails(text)].sort((a, b) => a.start - b.start);
}

export interface ContactSummary {
  phone: string | null;
  email: string | null;
}

/** Số và email mới nhất trong các tin khách (theo thứ tự cũ → mới). */
export function latestContact(texts: string[]): ContactSummary {
  let phone: string | null = null;
  let email: string | null = null;
  for (const t of texts) {
    for (const f of findContacts(t)) {
      if (f.kind === 'phone') phone = f.value;
      else email = f.value;
    }
  }
  return { phone, email };
}
