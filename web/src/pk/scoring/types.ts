// Kiểu dữ liệu của màn Chấm điểm CS, khớp JSON của /api/pk/scoring.
export type RunStatus = 'queued' | 'running' | 'done' | 'failed';
export type Role = 'agent' | 'lead' | 'manager' | 'admin';

export interface Notes {
  shift: string;
  target_min: number;
  ceiling_min: number;
  weights: { revenue: number; speed: number; quality: number };
  max_samples: number;
  min_turns_to_rank: number;
  min_samples_to_rank: number;
  tokens_per_sample: number;
  revenue: string;
}

export interface Run {
  id: number;
  page_ids: number[];
  period_from: string;
  period_to: string;
  sample_per_staff: number;
  status: RunStatus;
  progress_done: number;
  progress_total: number;
  est_tokens: number;
  tokens_in: number;
  tokens_out: number;
  cost_vnd: number;
  ai_calls: number;
  ai_errors: number;
  /** Số mẫu chưa chấm được vì AI lỗi khi lượt kết thúc (0 = đủ mẫu; lượt cũ không có thì 0) */
  missing_samples: number;
  fail_summary: { total: number; reasons: { code: string; reason: string; n: number }[]; example: string } | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  requested_by: number | null;
  requested_by_name: string | null;
}

/** Một lượt trong danh sách: kèm số tóm tắt khi lượt đã xong và người xem thấy cả đội (còn lại là null). */
export interface RunListItem extends Run {
  staff_count: number | null;
  avg_total: number | null;
  top: { label: string; score: number } | null;
}

export interface RunsResponse {
  role: Role;
  can_run: boolean;
  self_only: boolean;
  pages: { id: number; name: string; code: string | null }[];
  runs: RunListItem[];
  notes: Notes;
}

/** Gian nối giữa kỳ: số liệu tính từ lúc botHub bắt đầu nhận tin của gian (tu null = chưa nhận tin trực tiếp nào). Lượt chấm cũ không có mục này. */
export interface LiveStart {
  page_id: number;
  gian: string;
  tu: string | number | null;
}

export interface Estimate {
  tinh_tu?: LiveStart[];
  staff: number;
  samples: number;
  tokens: number;
  cost_vnd: number;
  /** Model dùng để ước tính; priced = false thì chưa có trong bảng giá, tính theo giá mặc định */
  model?: string;
  priced?: boolean;
  turns: number;
}

export interface Measures {
  hoi_thoai: number;
  luot_tra_loi: number;
  tin_gui: number;
  luot_ngoai_gio_truc: number;
  phan_hoi_tb_phut: number | null;
  phan_hoi_trung_vi_phut: number | null;
  phan_hoi_p90_phut: number | null;
  phan_hoi_dau_trung_vi_phut: number | null;
  ti_le_dat_muc_tieu: number | null;
  diem_toc_do: number | null;
  /** Đơn chốt và tiền hàng (đ); lượt chấm cũ không có */
  doanh_thu_vnd?: number;
  so_don?: number;
}

export interface Score {
  id: number;
  kind: 'staff' | 'bot' | 'platform';
  user_id: number | null;
  label: string;
  turns: number;
  speed_score: number | null;
  quality_score: number | null;
  revenue_score: number | null;
  total_score: number | null;
  sample_count: number;
  ranked: boolean;
}

export interface ScoreRow extends Score {
  measures: Measures | null;
  quality: { so_mau: number; so_mau_chon: number; loi_nang: number } | null;
}

export interface TeamHour {
  gio: number;
  khach_nhan: number;
  chua_tra_loi: number;
  phan_hoi_trung_vi_phut: number | null;
  ti_le_dat_muc_tieu: number | null;
}

export interface Summary {
  theo_gio_ca_nhom: TeamHour[];
  chua_tra_loi: { ma: string; gian: string; tu: string; da_cho_phut: number }[];
  chua_tra_loi_tong: number;
  luot_khach_nhan: number;
  /** Bình luận công khai chưa ai trả lời, đếm riêng (lượt chấm cũ không có) */
  binh_luan_chua_tra_loi?: number;
  tinh_tu?: LiveStart[];
  ai_loi_het: boolean;
}

export interface RunResponse {
  role: Role;
  self_only: boolean;
  pages: { id: number; name: string; code: string | null }[];
  run: Run;
  scores: ScoreRow[];
  summary: Summary | null;
  notes: Notes;
}

export interface CriterionResult {
  score: number | null;
  quote: string;
  verified: boolean;
}

export interface SampleResult {
  score: number | null;
  criteria: Record<string, CriterionResult>;
  groups: Record<string, number>;
  major_errors: { type: string; label: string; quote: string }[];
  best_quote: string;
  fix: { quote: string; rewrite: string };
  to_check: string;
}

export interface Sample {
  n: number;
  conversation_id: string;
  conv: string;
  page_id: number | null;
  shop: string;
  platform: string;
  date: string;
  wait_min: number | null;
  ai: 'ok' | 'loi';
  result: SampleResult | null;
  /** Mẫu lỗi: lý do ngắn do máy chủ ghi */
  ai_error?: string;
}

export interface Detail {
  do: Measures & { ngay_co_lam: number };
  theo_ngay: (Measures & { ngay: string })[];
  theo_gio: (Measures & { gio: number })[];
  mau: Sample[];
  chat_luong: { so_mau: number; so_mau_chon: number; nhom_tb: Record<string, number | null>; tieu_chi_tb: Record<string, number | null>; loi_nang: number };
  chua_cham: string[];
}

export interface ScoreResponse {
  role: Role;
  run: Run;
  score: Score & { detail: Detail };
  notes: Notes;
}
