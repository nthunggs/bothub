// Tên 9 tiêu chí và 3 nhóm của thang chấm chất lượng (khớp src/server/cs-scoring/quality.ts) để hiện ở màn Chấm điểm CS.
export const GROUP_LABEL: Record<string, string> = { tu_van: 'Tư vấn (50%)', van_phong: 'Văn phong (25%)', thai_do: 'Thái độ (25%)' };

export const CRITERIA: { key: string; group: string; label: string }[] = [
  { key: 'hieu_nhu_cau', group: 'tu_van', label: 'Hiểu nhu cầu' },
  { key: 'dung_thong_tin', group: 'tu_van', label: 'Đúng thông tin' },
  { key: 'goi_y_phu_hop', group: 'tu_van', label: 'Gợi ý phù hợp' },
  { key: 'dan_toi_buoc_tiep', group: 'tu_van', label: 'Dẫn tới bước tiếp' },
  { key: 'xung_ho', group: 'van_phong', label: 'Xưng hô và lời chào' },
  { key: 'ro_gon', group: 'van_phong', label: 'Rõ và gọn' },
  { key: 'lich_su', group: 'thai_do', label: 'Lịch sự, kiên nhẫn' },
  { key: 'xu_ly_phan_nan', group: 'thai_do', label: 'Xử lý phàn nàn' },
  { key: 'theo_toi_cung', group: 'thai_do', label: 'Theo tới cùng' },
];

export const PART_LABEL: Record<string, string> = { toc_do: 'tốc độ', chat_luong: 'chất lượng', doanh_thu: 'doanh thu' };
