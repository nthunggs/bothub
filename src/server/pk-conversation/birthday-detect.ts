// Nhận ra ngày sinh khách tự nhắn. Hàm thuần, chỉ dùng ở máy chủ (khác contact-detect.ts, không có bản sao ở giao diện).

const BIRTHDAY_KEYWORD = /(?<![\p{L}\p{N}])(?:sinh\s*nh[aâạậ]t|ng[aàáâ]y\s*sinh|sinh\s*ng[aàáâ]y|sn|dob|birth\s*day|bday)(?![\p{L}\p{N}])/gu;
const NUMERIC_DATE = /(?<![\d/.\-])(\d{1,2})\s*[/\-.]\s*(\d{1,2})(?:\s*[/\-.]\s*(\d{4}|\d{2}))?(?!\d|[/\-.]\d)/g;
const WORDED_DATE = /(?<![\p{L}\p{N}])(?:ng[aàáâ]y\s+)?(\d{1,2})\s+th[aáà]ng\s+(\d{1,2})(?:\s+n[aăằ]m\s+(\d{4}|\d{2})(?!\d))?/gu;

interface DateHit {
  start: number;
  end: number;
  value: string;
}

/** Ngày hợp lệ của lịch (có năm thì kiểm theo năm đó; không năm thì cho phép 29/02) và năm không sau năm hiện tại. */
function toBirthday(day: number, month: number, yearRaw: string | undefined, nowYear: number): string | null {
  if (month < 1 || month > 12 || day < 1) return null;
  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  if (yearRaw === undefined) return day <= new Date(Date.UTC(2000, month, 0)).getUTCDate() ? `${dd}/${mm}` : null;
  let year = Number(yearRaw);
  if (yearRaw.length === 2) year += year > nowYear % 100 ? 1900 : 2000;
  if (year < 1900 || year > nowYear) return null;
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return `${dd}/${mm}/${year}`;
}

/**
 * Ngày sinh trong một tin khách. Chỉ nhận khi cùng tin có từ khoá ("sinh nhật", "ngày sinh", "sn", "sinh ngày", "dob", "birthday")
 * và có ngày hợp lệ dạng dd/mm/yyyy, dd-mm-yyyy, dd.mm.yy, dd/mm hay "ngày 12 tháng 3 năm 1995". Nhiều ngày trong tin thì lấy ngày đứng ngay sau từ khoá (gần nhất); không có ngày nào sau từ khoá mới lấy ngày đứng trước.
 * Trả `dd/mm/yyyy` hoặc `dd/mm`; không chắc thì null.
 */
export function detectBirthday(text: string, now: Date = new Date()): string | null {
  const t = text.normalize('NFC').toLowerCase();
  const keys = [...t.matchAll(BIRTHDAY_KEYWORD)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
  if (!keys.length) return null;
  const nowYear = new Date(now.getTime() + 7 * 3600_000).getUTCFullYear(); // giờ Việt Nam
  const hits: DateHit[] = [];
  for (const re of [NUMERIC_DATE, WORDED_DATE]) {
    for (const m of t.matchAll(re)) {
      const value = toBirthday(Number(m[1]), Number(m[2]), m[3], nowYear);
      if (value) hits.push({ start: m.index!, end: m.index! + m[0].length, value });
    }
  }
  let best: { gap: number; value: string } | null = null;
  for (const h of hits) {
    const gap = Math.min(...keys.map((k) => (h.start >= k.end ? h.start - k.end : k.start >= h.end ? 1000 + k.start - h.end : 0)));
    if (!best || gap < best.gap) best = { gap, value: h.value };
  }
  return best?.value ?? null;
}

/** Ngày sinh mới nhất trong các tin khách (theo thứ tự cũ → mới). */
export function latestBirthday(texts: string[], now: Date = new Date()): string | null {
  let out: string | null = null;
  for (const t of texts) out = detectBirthday(t, now) ?? out;
  return out;
}
