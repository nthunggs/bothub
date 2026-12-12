// Dịch ngược câu trả lời của bot sang tiếng Việt để kiểm cụm cấm (bộ cụm cấm cứng chỉ có bản tiếng Việt và tiếng Anh).
// Chỉ gọi cho câu bằng ngôn ngữ khác tiếng Việt và tiếng Anh, khi công tắc "Bot trả lời theo ngôn ngữ của khách" đang bật.
// Một lượt gọi mô hình nhanh, ghi chi phí vào thống kê Translator (qua bộ dịch chung). Lỗi hoặc quá giờ: trả lý do để giữ nháp.
import { findBanned } from '../../worker/guardrails.js';
import { defaultTranslateAi, translateInbound, type TranslateAi } from './translate.js';

/** Quá thời gian này thì coi như dịch ngược lỗi và giữ nháp (một câu ngắn, mô hình nhanh) */
export const BACK_TRANSLATE_TIMEOUT_MS = 20_000;

export interface BackTranslation {
  /** Bản tiếng Việt của câu; null = không dịch ngược được */
  vi: string | null;
  /** Lý do bằng lời thường khi vi = null */
  failure: string | null;
  /** Tiền của lượt dịch ngược (VND), để hiện ở màn Thử bot; đã ghi vào thống kê Translator */
  costVnd: number;
}

export type BackTranslateFn = (text: string) => Promise<BackTranslation>;

export interface BackTranslateDeps {
  ai?: TranslateAi;
  timeoutMs?: number;
}

/** Dịch ngược một câu sang tiếng Việt bằng bộ dịch chung (mô hình nhanh). Không ném lỗi. */
export async function backTranslateReply(text: string, deps: BackTranslateDeps = {}): Promise<BackTranslation> {
  let cost = 0;
  const base = deps.ai ?? defaultTranslateAi;
  const run: TranslateAi = async (input) => {
    const res = await base(input);
    cost += res.costVnd;
    return res;
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    const t = await Promise.race([
      translateInbound(text, run, { anyLang: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('quá giờ')), deps.timeoutMs ?? BACK_TRANSLATE_TIMEOUT_MS);
      }),
    ]);
    // AI báo câu vốn là tiếng Việt: kiểm thẳng câu gốc
    const vi = t.vietnamese ?? (t.lang === 'vi' ? text : null);
    if (!vi?.trim()) return { vi: null, failure: 'bộ dịch trả bản dịch rỗng', costVnd: cost };
    return { vi, failure: null, costVnd: cost };
  } catch (e) {
    return { vi: null, failure: `lỗi bộ dịch (${(e as Error).message.slice(0, 80)})`, costVnd: cost };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ForeignReplyCheck {
  /** Bản dịch ngược tiếng Việt (null khi dịch lỗi) */
  vi: string | null;
  /** Việc nhân viên cần kiểm; rỗng = câu sạch, đi tiếp như câu tiếng Việt */
  notes: string[];
  costVnd: number;
}

/**
 * Kiểm cụm cấm cho câu bằng ngôn ngữ khác tiếng Việt và tiếng Anh: dịch ngược rồi dò bộ cụm cấm tiếng Việt trên bản dịch
 * (cộng bộ tiếng Anh trên câu gốc, phòng câu pha tiếng Anh). Có cụm cấm hoặc dịch ngược lỗi thì trả lý do để giữ nháp.
 */
export async function checkForeignReply(text: string, kbBanned: string[], backTranslate: BackTranslateFn = backTranslateReply): Promise<ForeignReplyCheck> {
  const bt = await backTranslate(text);
  if (bt.vi === null) {
    return { vi: null, costVnd: bt.costVnd, notes: [`chưa dịch ngược được câu trả lời sang tiếng Việt để kiểm cụm cấm (${bt.failure ?? 'không rõ lỗi'}), nhân viên xem nháp rồi gửi`] };
  }
  const hits = [...new Set([...findBanned(bt.vi, kbBanned), ...findBanned(text, kbBanned, 'en')])];
  const notes = hits.length ? [`bản dịch ngược tiếng Việt của câu trả lời có cụm cấm: ${hits.map((h) => `"${h}"`).join(', ')}, nhân viên xem nháp rồi gửi`] : [];
  return { vi: bt.vi, notes, costVnd: bt.costVnd };
}
