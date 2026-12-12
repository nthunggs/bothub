// Ngưỡng chấm điểm CS đã duyệt 01/12/2026 (khớp bộ quy tắc chấm điểm CS gốc). Không tự đổi số ở đây:
// đổi ngưỡng là đổi cách chấm người, phải được người phụ trách duyệt trước. Bài kiểm có so với file cấu hình gốc khi máy có file đó.
import type { WorkHours } from '../pk-statistics/time.js';

export interface CsConfig {
  /** Giờ trực mặc định (phút trong ngày) cho gian chưa đặt giờ làm việc ở Cài đặt */
  shift: { startMin: number; endMin: number };
  /** Trả lời trong ngần này phút thì 100 điểm tốc độ */
  targetMin: number;
  /** Từ ngần này phút trở lên là 0 điểm tốc độ */
  ceilingMin: number;
  weights: { revenue: number; speed: number; quality: number };
  /** Chưa đặt thì điểm doanh thu để trống */
  revenueTargetPerDay: number | null;
}

export const CS_CONFIG: CsConfig = {
  shift: { startMin: 8 * 60, endMin: 22 * 60 },
  targetMin: 5,
  ceilingMin: 60,
  weights: { revenue: 30, speed: 30, quality: 40 },
  revenueTargetPerDay: null,
};

/** Số hội thoại mẫu tối đa mỗi nhân viên mỗi kỳ */
export const MAX_SAMPLES_PER_STAFF = 8;
/** Dưới ngần này lượt trả lời hoặc mẫu thì nêu số, không xếp hạng */
export const MIN_TURNS_TO_RANK = 20;
export const MIN_SAMPLES_TO_RANK = 5;
/**
 * Ước tính token mỗi hội thoại mẫu, đo từ lượt chấm thật ngày 09/12/2026 bằng model chạy nền (76 mẫu: 210.781 token vào, 240.700 token ra;
 * lượt 05/12 bằng model mặc định ra ít hơn, 33 mẫu: 82.873 vào, 55.990 ra). Lấy số cao để ước tính không thấp hơn tiền thật:
 * vào = thang chấm + hội thoại, ra = điểm 9 tiêu chí kèm câu trích.
 */
export const TOKENS_IN_PER_SAMPLE = 2800;
export const TOKENS_OUT_PER_SAMPLE = 3200;
export const TOKENS_PER_SAMPLE = TOKENS_IN_PER_SAMPLE + TOKENS_OUT_PER_SAMPLE;

export const BOT_LABEL = 'Bot';
export const PLATFORM_LABEL = 'Trả lời trên sàn';

export function defaultWorkHours(cfg: CsConfig = CS_CONFIG): WorkHours {
  return Array.from({ length: 7 }, () => [[cfg.shift.startMin, cfg.shift.endMin]] as [number, number][]);
}
