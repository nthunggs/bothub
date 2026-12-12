// Trạng thái xin đánh giá Google của khách trong một hội thoại: nhãn trên nút, câu hỏi lại trước khi xin.
export interface AskStatus {
  gender: 'male' | 'female' | null;
  reviewed: { page_id: number; store: string; stars: number; at: string }[];
  maybe: { page_id: number; store: string; stars: number; at: string }[];
  asked: { page_id: number; store: string; at: string; staff: string | null }[];
  my_page_id: number | null;
}
/** dd/mm theo giờ Việt Nam */
const ddmm = (iso: string): string => {
  const d = new Date(Date.parse(iso) + 7 * 3_600_000);
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export type AskState =
  | { kind: 'reviewed'; label: string; confirm: string }
  | { kind: 'asked'; label: string; confirm: string }
  | { kind: 'maybe'; label: string; confirm: string }
  | { kind: 'none'; hint: string | null };
/** Khách đã đánh giá / đã được xin ở cửa hàng của nhân viên chưa; cửa hàng khác chỉ thành ghi chú trên tooltip. */
export function askStateOf(st: AskStatus | null): AskState {
  if (!st) return { kind: 'none', hint: null };
  const mine = st.my_page_id;
  const here = <T extends { page_id: number }>(a: T[]): T | undefined => (mine === null ? undefined : a.find((x) => x.page_id === mine));
  const r = here(st.reviewed);
  if (r) return { kind: 'reviewed', label: `Đã đánh giá ${r.store} · ${r.stars} sao · ${ddmm(r.at)}`, confirm: 'Khách này đã đánh giá rồi. Vẫn xin lần nữa?' };
  const a = here(st.asked);
  if (a) return { kind: 'asked', label: `Đã xin ${ddmm(a.at)}${a.staff ? ` (${a.staff})` : ''}`, confirm: `Đã xin đánh giá ngày ${ddmm(a.at)}${a.staff ? ` (${a.staff})` : ''} mà chưa thấy đánh giá về. Vẫn xin lại?` };
  const m = here(st.maybe);
  if (m) return { kind: 'maybe', label: 'Có thể đã đánh giá (trùng tên)', confirm: `Có người đánh giá ${m.store} ngày ${ddmm(m.at)} trùng tên khách này (${m.stars} sao), chưa chắc là khách. Vẫn xin?` };
  const other = [...st.reviewed.filter((x) => x.page_id !== mine), ...st.maybe.filter((x) => x.page_id !== mine)][0];
  return { kind: 'none', hint: other ? `Khách đã đánh giá ${other.store} ngày ${ddmm(other.at)}` : null };
}

