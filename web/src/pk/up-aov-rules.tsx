// Quy tắc ghi nhận doanh số Up AOV (upsell, cross-sell, CTKM sau khi duyệt đơn), viết cho nhân viên và quản lý đọc.
// Một nguồn chữ dùng ở hai chỗ: Thống kê › Up AOV và thẻ gợi ý trong khung chat. Sửa cách tính ở máy chủ
// (src/lib/upsell/events.ts) thì sửa câu ở đây cho khớp.
import './up-aov-rules.css';

/** Các câu quy tắc; `days` là số ngày còn tính sau lần bấm (máy chủ trả về, mặc định 7) */
export function upAovRules(days = 7): { title: string; text: string }[] {
  return [
    { title: 'Kênh áp dụng', text: 'Hội thoại Facebook, Instagram, Zalo OA và Zalo cá nhân. Gian sàn (Shopee, TikTok) không tính.' },
    {
      title: 'Ai được tính',
      text: 'Người bấm "Chèn lời mời" hoặc "Thêm vào đơn" trên thẻ gợi ý. Tự gõ lời mời mà không bấm trên thẻ thì hệ thống không biết để tính. Nhiều người cùng mời một sản phẩm thì tính cho người bấm gần nhất trước khi khách mua.',
    },
    {
      title: 'Khi nào được tính',
      text: `Khách mua đúng sản phẩm đã mời, hoặc sản phẩm thuộc CTKM đã giới thiệu, trong ${days} ngày, cùng hội thoại. Có hai cách ghi nhận: lập đơn mới trong botHub (nút "Thêm vào đơn" hoặc "Tạo đơn"), hoặc thêm sản phẩm vào đơn cũ ngay trên Sapo.`,
    },
    { title: 'Upsell', text: 'Chỉ tính phần chênh: tiền hàng của sản phẩm mới trừ tiền hàng của sản phẩm khách đã đặt trước đó. Ví dụ khách đổi hũ 1.650.000 đ sang hũ 2.990.000 đ thì ghi nhận 1.340.000 đ.' },
    { title: 'Cross-sell và CTKM', text: 'Tính cả tiền hàng của sản phẩm khách mua thêm. Sản phẩm vừa được mời riêng vừa thuộc CTKM thì tính vào upsell hoặc cross-sell, không tính hai lần.' },
    { title: 'Tiền hàng', text: 'Đã trừ giảm giá, không gồm phí giao hàng. Đơn huỷ không tính.' },
    {
      title: 'Sản phẩm thêm trên Sapo',
      text: 'botHub đọc lại đơn Sapo khoảng mỗi giờ nên số lên chậm hơn đơn lập trong botHub. Khách bỏ sản phẩm khỏi đơn hoặc đổi số lượng trong tuần đầu thì doanh số được gỡ hoặc cập nhật theo.',
    },
  ];
}

/** Danh sách quy tắc; `compact` dùng trong khung hẹp (thẻ gợi ý ở khung chat) */
export function UpAovRules({ days, compact = false }: { days?: number; compact?: boolean }) {
  return (
    <dl className={`pk-upaov-rules${compact ? ' compact' : ''}`}>
      {upAovRules(days).map((r) => (
        <div key={r.title}>
          <dt>{r.title}</dt>
          <dd>{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}
