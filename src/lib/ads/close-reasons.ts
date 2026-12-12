// Cài đặt của việc chấm "lý do không chốt" cho hội thoại từ quảng cáo: danh sách lý do, giờ chạy mỗi ngày, số ngày tính đơn cho quảng cáo.
// Mọi giá trị sửa được trong Cài đặt; mặc định dưới đây trung tính, không gắn với ngành hàng hay công ty nào.
import { query } from '../../db/index.js';

export interface CloseReason {
  key: string;
  label: string;
}

export const DEFAULT_CLOSE_REASONS: CloseReason[] = [
  { key: 'no_need', label: 'Hỏi tham khảo, chưa có nhu cầu' },
  { key: 'mismatch', label: 'Sản phẩm hoặc giá khác với quảng cáo' },
  { key: 'not_target', label: 'Ngoài đối tượng, tin rác hoặc nhắn nhầm' },
  { key: 'price', label: 'Chê giá, so với nơi khác' },
  { key: 'out_of_stock', label: 'Hết hàng hoặc hết loại khách cần' },
  { key: 'shipping', label: 'Phí giao hàng hoặc thời gian giao' },
  { key: 'trust', label: 'Chưa tin tưởng sản phẩm hoặc cửa hàng' },
  { key: 'silent', label: 'Khách im lặng sau khi được tư vấn' },
  { key: 'slow_reply', label: 'Trả lời chậm hoặc chưa trả lời khách' },
  { key: 'bought_elsewhere', label: 'Đã mua ở kênh khác' },
  { key: 'pending', label: 'Còn đang trao đổi, hẹn mua sau' },
  { key: 'other', label: 'Lý do khác' },
];
/** Lý do dùng khi AI trả về mã không có trong danh sách */
export const FALLBACK_REASON_KEY = 'other';

export const CLOSE_REASON_KEYS = {
  reasons: 'close_reasons',
  enabled: 'close_reason_enabled',
  runHour: 'close_reason_run_hour',
  maxPerRun: 'close_reason_max_per_run',
  attributionDays: 'ads_attribution_days',
  flagNoOrderDays: 'ads_flag_no_order_days',
  flagMetaRatio: 'ads_flag_meta_ratio',
  lastRunDay: 'close_reason_last_run_day',
} as const;

export interface CloseReasonSettings {
  reasons: CloseReason[];
  /** Tự chấm mỗi ngày một lượt */
  enabled: boolean;
  /** Giờ chạy (0–23, giờ Việt Nam), đặt bằng giờ hết ca */
  runHour: number;
  /** Trần số hội thoại mỗi lượt, để tiền AI không vượt dự tính */
  maxPerRun: number;
  /** Đơn tạo trong chừng này ngày sau lần bấm quảng cáo thì tính cho quảng cáo đó */
  attributionDays: number;
  /** Dashboard Ads đánh dấu quảng cáo tiêu tiền chừng này ngày liền mà chưa có đơn Sapo */
  flagNoOrderDays: number;
  /** Dashboard Ads đánh dấu quảng cáo có đơn Meta báo gấp chừng này lần đơn Sapo ghi nhận */
  flagMetaRatio: number;
}

export const DEFAULT_CLOSE_REASON_SETTINGS: CloseReasonSettings = { reasons: DEFAULT_CLOSE_REASONS, enabled: true, runHour: 22, maxPerRun: 300, attributionDays: 7, flagNoOrderDays: 3, flagMetaRatio: 3 };

const REASON_KEY_RE = /^[a-z0-9_]{2,40}$/;

/** Danh sách lý do hợp lệ: mã chữ thường không dấu, nhãn không rỗng, không trùng mã; sai hết thì dùng mặc định. */
export function cleanReasons(raw: unknown): CloseReason[] {
  if (!Array.isArray(raw)) return DEFAULT_CLOSE_REASONS;
  const seen = new Set<string>();
  const out: CloseReason[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const key = String((r as CloseReason).key ?? '').trim();
    const label = String((r as CloseReason).label ?? '').trim().slice(0, 80);
    if (!REASON_KEY_RE.test(key) || !label || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label });
  }
  return out.length ? out : DEFAULT_CLOSE_REASONS;
}

const int = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback);

export async function loadCloseReasonSettings(): Promise<CloseReasonSettings> {
  const k = CLOSE_REASON_KEYS;
  const rows = await query<{ key: string; value: unknown }>('SELECT key, value FROM settings WHERE key = ANY($1::text[])', [[k.reasons, k.enabled, k.runHour, k.maxPerRun, k.attributionDays, k.flagNoOrderDays, k.flagMetaRatio]]);
  const s = new Map(rows.map((r) => [r.key, r.value]));
  const d = DEFAULT_CLOSE_REASON_SETTINGS;
  return {
    reasons: s.has(k.reasons) ? cleanReasons(s.get(k.reasons)) : d.reasons,
    enabled: s.get(k.enabled) !== false,
    runHour: int(s.get(k.runHour), 0, 23, d.runHour),
    maxPerRun: int(s.get(k.maxPerRun), 1, 2000, d.maxPerRun),
    attributionDays: int(s.get(k.attributionDays), 1, 30, d.attributionDays),
    flagNoOrderDays: int(s.get(k.flagNoOrderDays), 1, 14, d.flagNoOrderDays),
    flagMetaRatio: int(s.get(k.flagMetaRatio), 2, 20, d.flagMetaRatio),
  };
}
