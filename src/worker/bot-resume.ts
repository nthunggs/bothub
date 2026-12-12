// Mốc bot nhận lại hội thoại (chốt 06/12/2026): bot đã giao cho người mà không ai bấm "Giao lại bot" thì qua 0:00 giờ Việt Nam
// bot trả lời lại từ tin tiếp theo của khách. Chạy một lần mỗi ngày; worker ngừng qua 0:00 thì chạy bù ngay khi lên lại.
import { getSetting, setSetting } from '../db/index.js';
import { inboxRepo } from '../inbox/repo.js';

const KEY = 'bot_resume_day';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });
/** Ngày theo giờ Việt Nam, dạng 2026-12-06 */
export const vnDay = (d: Date): string => dayFmt.format(d);

export interface ResumeDeps {
  getDay: () => Promise<string | null>;
  setDay: (day: string) => Promise<void>;
  release: () => Promise<number>;
}
const realDeps: ResumeDeps = {
  getDay: () => getSetting<string | null>(KEY, null),
  setDay: (day) => setSetting(KEY, day),
  release: () => inboxRepo.releaseHeldToBot(),
};

// Ngày đã chạy gần nhất mà tiến trình này biết: mỗi vòng worker chỉ so chuỗi, không hỏi DB
let knownDay: string | null = null;

/** Sang ngày mới (giờ Việt Nam) mà chưa chạy thì đánh dấu hội thoại nhân viên còn giữ. Trả số hội thoại, hoặc null khi hôm nay đã chạy. */
export async function resumeBotAfterMidnight(now: Date, deps: ResumeDeps = realDeps): Promise<number | null> {
  const today = vnDay(now);
  if (knownDay === today) return null;
  if ((await deps.getDay()) === today) {
    knownDay = today;
    return null;
  }
  const n = await deps.release();
  await deps.setDay(today);
  knownDay = today;
  return n;
}

/** Chỉ dùng trong kiểm thử */
export const resetResumeMemo = (): void => {
  knownDay = null;
};
