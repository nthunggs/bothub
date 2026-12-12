// Kiểu dữ liệu của màn Thống kê, khớp JSON của /api/pk/statistics.
export type Mode = 'day' | 'hour';
export type TabKey = 'overview' | 'page' | 'user' | 'scoring' | 'bot' | 'upsell' | 'engagement' | 'tag' | 'call-center' | 'ads' | 'feedback' | 'export';

export const UNSUPPORTED = 'Chưa hỗ trợ';

export interface StatBase {
  role: 'agent' | 'lead' | 'manager' | 'admin';
  self_only: boolean;
  range: { from: number; to: number };
  pages: { id: number; name: string; code: string | null }[];
}

export interface UpsellCounts {
  shown: number; inserted: number;
  upsell_orders: number; upsell_vnd: number; cross_orders: number; cross_vnd: number; promo_orders: number; promo_vnd: number;
  /** Số đơn có ít nhất một dòng được ghi nhận, và tổng tiền hàng ghi nhận */
  orders: number; total_vnd: number;
}
export interface UpsellWinRow {
  id: number; at: number; staff: number; name: string; item: 'upsell' | 'cross_sell' | 'promo'; promo_name: string | null;
  order_name: string | null; title: string; qty: number; amount_vnd: number;
  /** Tiền hàng của sản phẩm cũ đã trừ (upsell) và nguồn: đơn mới trong botHub hay sản phẩm thêm trên Sapo */
  base_vnd: number; source: 'order' | 'sapo_edit';
}
export interface UpsellResponse extends StatBase {
  /** Số ngày sau lần chèn lời mời mà đơn của khách còn được tính */
  attribution_days: number;
  data: { byStaff: ({ staff: number; name: string } & UpsellCounts)[]; byDay: ({ day: string } & UpsellCounts)[]; total: UpsellCounts };
  wins: UpsellWinRow[];
  wins_more: number;
  staff: StaffOption[];
}

export interface StaffOption {
  id: number;
  name: string;
}

export interface OverviewData {
  keys: string[];
  series: { totalInter: number[]; newCust: number[]; orders: number[]; msgs: number[]; comments: number[]; newMsgConv: number[]; custMessages: number[]; custComments: number[] };
  totals: { totalInter: number; orders: number; messages: number; comments: number; newMsgConv: number; newCust: number; custMessages: number; custComments: number };
  prev: { totalInter: number; messages: number; comments: number; newMsgConv: number; newCust: number };
  care: { avgRespMs: number | null; within5Rate: number | null; sessions: number; prevAvgRespMs: number | null };
  byHour: number[];
  topLabels: { id: number; name: string; tone: number; net: number }[];
}
export interface OverviewResponse extends StatBase {
  data: OverviewData;
  waiting: { waiting: number; backlog: number; commentWaiting: number; commentBacklog: number; due: number; waitMinutes: number; list: { id: number; customer_name: string | null; page_name: string; waited_minutes: number }[] };
  top_staff: { staff: number; name: string; messageSessions: number; commentSessions: number }[];
}

export type PageCols = 'newCust' | 'phoneDay' | 'phoneNew' | 'custComments' | 'custMessages' | 'pageComments' | 'pageMessages' | 'newMsgConv' | 'returning' | 'orders';
export type PageRow = Record<PageCols, number> & { key: string };
export interface PageResponse extends StatBase {
  data: { rows: PageRow[]; total: Record<PageCols, number> };
  prev: Record<PageCols, number>;
}

export interface StaffRow {
  staff: number;
  comments: number;
  commentSessions: number;
  messages: number;
  messageSessions: number;
  avgRespMs: number | null;
  phonesBrought: number;
  /** Số đơn chốt: đơn duyệt tạo lên Sapo, tính cho người duyệt */
  orders: number;
  replyRatio: number | null;
}
export interface UserResponse extends StatBase {
  data: {
    byStaff: StaffRow[];
    total: Omit<StaffRow, 'staff' | 'replyRatio'>;
    byTime: ({ key: string } & Omit<StaffRow, 'staff'>)[];
    top5Fastest: { staff: number; avgRespMs: number }[];
    names: Record<string, string>;
  };
  team_avg_resp_ms: number | null;
  staff: StaffOption[];
}

export type InterCols = 'oldCust' | 'newCust' | 'total' | 'messages' | 'comments' | 'newMsgConv';
export type InterRow = Record<InterCols, number>;
export interface EngagementResponse extends StatBase {
  data: {
    block: InterRow;
    prevBlock: InterRow;
    byTime: ({ key: string } & InterRow)[];
    byStaff: ({ staff: number; name: string } & InterRow)[];
    total: InterRow;
    noStaffNewMsgConv: number;
  };
  staff: StaffOption[];
}

export interface LabelRow {
  id: number;
  name: string;
  tone: number;
  attach: number;
  detach: number;
  net: number;
  byBucket: Record<string, number>;
}
export interface TagResponse extends StatBase {
  data: { rows: LabelRow[]; keys: string[]; top5: LabelRow[]; share: { id: number; name: string; tone: number; share: number }[]; totalNet: number };
}

export interface ExportItem {
  id: number;
  from_at: string;
  to_at: string;
  filters: { kinds: string[]; label_ids: number[]; format: 'csv' | 'phones_txt' };
  status: 'done' | 'failed';
  row_count: number;
  file_name: string | null;
  error: string | null;
  created_at: string;
  requested_by: string | null;
}

export interface AdMetrics {
  conversations: number;
  newCust: number;
  phones: number;
  phoneRate: number | null;
  avgRespMs: number | null;
  responded: number;
  closed: number;
  cost: null;
}
export type AdRow = AdMetrics & { key: string; name: string; adId?: string; platform?: string };
export interface AdsResponse extends StatBase {
  data: { keys: string[]; byDay: ({ key: string } & AdMetrics)[]; total: AdMetrics; byAd: AdRow[]; byPage: AdRow[]; closeLabels: string[] };
  unsupported: { cost: string };
}

/** Một quảng cáo ở /pk/statistics/ads-dashboard: số liệu Meta (null khi chưa có), hội thoại theo lần bấm, đơn và doanh thu Sapo, lý do không chốt. */
export interface DashAdRow {
  adId: string;
  name: string | null;
  campaign: string | null;
  status: string | null;
  creative: string | null;
  body: string | null;
  thumbnail: string | null;
  sampleConversationId: number | null;
  postId: string | null;
  account: string | null;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  metaConversations: number | null;
  metaOrders: number | null;
  metaRevenue: number | null;
  conversations: number;
  won: number;
  sapoOrders: number;
  sapoRevenue: number;
  reasons: Record<string, number>;
  flags: { key: 'no_order' | 'meta_over'; text: string }[];
}
export interface DashDay {
  day: string;
  revenueAll: number;
  ordersAll: number;
  spend: number;
  adRevenue: number;
  adOrders: number;
}
export interface AdsDashData {
  days: DashDay[];
  total: { revenueAll: number; ordersAll: number; spend: number; metaOrders: number; metaRevenue: number; adRevenue: number; adOrders: number; conversations: number; won: number };
  sources: { source: string; orders: number; revenue: number }[];
  ads: DashAdRow[];
  reasons: { key: string; label: string }[];
  reasonTotals: Record<string, number>;
  attributionDays: number;
  flagNoOrderDays: number;
  flagMetaRatio: number;
  flagged: number;
  salesCoverage?: { from: string | null; missingDays: number; adRevenueCovered: number };
  status: { adsAccounts: number; adsLastSync: string | null; adsError: string | null; salesStores: number; salesLastSync: string | null; currency: string | null };
}
export interface AdsDashResponse extends StatBase {
  data: AdsDashData;
}

export interface ReviewCounts {
  total: number;
  positive: number;
  negative: number;
  recommendRate: number | null;
}
export interface ReviewItem {
  id: number;
  page: number;
  page_name: string;
  reviewer: string | null;
  text: string | null;
  recommendation: 'positive' | 'negative' | null;
  rating: number | null;
  at: number;
}
export interface ReviewAllTime {
  total: number;
  positive: number;
  negative: number;
  recommendRate: number | null;
  rated: number;
  avgRating: number | null;
  capped: boolean;
}
export interface ReviewSync {
  page: number;
  name: string;
  status: 'never' | 'ok' | 'no_token' | 'no_permission' | 'error';
  detail: string | null;
  attempted_at: number | null;
  succeeded_at: number | null;
  fetched: number;
  stored: number;
  allTime: ReviewAllTime | null;
}
export interface FeedbackResponse extends StatBase {
  data: {
    total: ReviewCounts;
    prev: ReviewCounts;
    keys: string[];
    byDay: ({ key: string } & ReviewCounts)[];
    byPage: ({ key: string; name: string } & ReviewCounts)[];
    latest: ReviewItem[];
    sync: ReviewSync[];
    allTime: ReviewAllTime | null;
    retentionDays: number;
    unsupported: { id: number; name: string; platform: string; reason: 'marketplace' | 'not_connected' }[];
  };
  unsupported: { marketplace: string };
}

/** Một tuần của bảng điểm bot (thứ Hai đầu tuần, giờ Việt Nam). */
export interface BotWeek {
  week: string;
  turns: number;
  sent: number;
  handoff: number;
  drafted: number;
  held: number;
  price_unasked: number;
  replied: number;
  /** Câu bot gửi đã qua đủ 24 giờ: mẫu số của tỉ lệ khách nhắn tiếp */
  replied_base: number;
  order_convs: number;
  order_approved: number;
  handoff_reasons: { reason: string; count: number }[];
}
export interface BotCoverage {
  selected: { id: number; name: string; has_bot: boolean; bot_on: boolean; mode_inbox: 'off' | 'draft' | 'auto'; mode_comment: 'off' | 'draft' | 'auto' }[];
  others: { id: number; name: string; turns: number }[];
}
export interface BotScoreboardResponse {
  role: StatBase['role'];
  pages: StatBase['pages'];
  weeks: BotWeek[];
  coverage: BotCoverage;
}
