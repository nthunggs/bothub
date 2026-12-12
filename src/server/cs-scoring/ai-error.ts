// Mô tả lỗi AI ở từng mẫu chấm: tên nhà cung cấp và câu lỗi của cổng AI (cắt 200 ký tự), kèm lý do ngắn cho người xem.
// Không lưu nội dung hội thoại hay khoá: chỉ lấy tên lỗi và thông điệp mà router đã cắt ngắn.
import { AllProvidersFailed } from '../../lib/ai-providers/types.js';

export interface AiFailure {
  /** Mã lý do (gom nhóm) */
  code: string;
  /** Lý do ngắn cho người xem, không kèm tiền tố "AI lỗi:" */
  reason: string;
  /** "<nhà cung cấp>: <câu lỗi>" cắt 200 ký tự, để tra log */
  detail: string;
}

const RULES: { code: string; reason: string; re: RegExp }[] = [
  { code: 'het_luot', reason: 'cổng AI hết lượt (429)', re: /\b429\b|rate.?limit|usage limit|quota|too many requests/i },
  { code: 'het_tien', reason: 'cổng AI hết tiền hoặc hết hạn mức (402)', re: /\b402\b|credit|billing|insufficient|payment required/i },
  { code: 'tu_choi_khoa', reason: 'cổng AI từ chối khoá (401/403)', re: /\b40[13]\b|unauthori[sz]ed|forbidden|invalid.{0,10}api.?key/i },
  { code: 'khong_thay_model', reason: 'cổng AI không thấy model (404)', re: /\b404\b|not found|no such model|unknown model/i },
  { code: 'cong_loi', reason: 'cổng AI lỗi hoặc không phản hồi', re: /\b5\d\d\b|timeout|timed out|econn|enotfound|fetch failed|socket|overloaded|unavailable|locked|exhaust|bad gateway/i },
  { code: 'sai_mau', reason: 'AI trả sai mẫu kết quả', re: /AiSchemaInvalid|sai mẫu/i },
  { code: 'tu_choi_tra_loi', reason: 'AI từ chối trả lời', re: /AiRefusal|từ chối trả lời/i },
];

export const MISSING_IN_REPLY: AiFailure = { code: 'bo_sot', reason: 'AI bỏ sót hội thoại trong câu trả lời', detail: 'AI không trả điểm cho hội thoại này' };

const clip = (s: string): string => s.slice(0, 200);

export function describeFailure(e: unknown): AiFailure {
  const attempts = e instanceof AllProvidersFailed ? e.attempts : [];
  const last = attempts[attempts.length - 1];
  const err = e as Error;
  const detail = last ? clip(`${last.name}: ${last.error}`) : clip(err?.name ?? 'Error'); // lỗi ngoài cổng AI: chỉ tên lỗi, thông điệp có thể chứa nội dung hội thoại
  // Xét mọi lần thử: lý do nặng nhất (hết lượt, hết tiền) có thể nằm ở AI thử trước
  const text = last ? attempts.map((a) => a.error).join(' | ') : `${err?.name ?? ''} ${err?.message ?? ''}`;
  const hit = RULES.find((r) => r.re.test(text));
  return { code: hit?.code ?? 'khac', reason: hit?.reason ?? 'AI không chấm được, lỗi không rõ', detail };
}

export interface FailSummary {
  total: number;
  reasons: { code: string; reason: string; n: number }[];
  example: string;
}

/** Gom các lỗi còn lại cuối lượt theo lý do, nhiều nhất trước. */
export function summarizeFailures(list: AiFailure[]): FailSummary | null {
  if (!list.length) return null;
  const by = new Map<string, { code: string; reason: string; n: number }>();
  for (const f of list) {
    const cur = by.get(f.code);
    if (cur) cur.n++;
    else by.set(f.code, { code: f.code, reason: f.reason, n: 1 });
  }
  return { total: list.length, reasons: [...by.values()].sort((a, b) => b.n - a.n), example: list[0]!.detail };
}

/** "AI lỗi: cổng AI hết lượt (429)" cho màn hình. */
export const failText = (s: FailSummary | null | undefined): string => (s?.reasons.length ? `AI lỗi: ${s.reasons.map((r) => r.reason).slice(0, 2).join('; ')}` : 'AI lỗi');
