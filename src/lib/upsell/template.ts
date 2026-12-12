// File mẫu của nguồn Up AOV: hai trang tính đúng tên và đúng cột botHub đọc, kèm dòng ví dụ trung tính và một trang "Hướng dẫn".
// Nội dung do máy chủ dựng từ columns.ts (một nguồn tên cột duy nhất); trình duyệt chỉ đóng gói thành .xlsx để tải.
import { CHANNEL_LABELS, PAIR_COLS, PAIR_TABLE, PROMO_COLS, PROMO_TABLE } from './columns.js';

export interface TemplateSheet {
  name: string;
  rows: string[][];
}

export const GUIDE_SHEET = 'Hướng dẫn';
export const TEMPLATE_FILE_NAME = 'mau-up-aov.xlsx';

/** Mã sản phẩm trong dòng ví dụ; người dùng thay bằng mã SKU thật trên Sapo */
export const EXAMPLE_SKUS = ['SKU-A1', 'SKU-B1'] as const;

export function upsellTemplateSheets(): TemplateSheet[] {
  const p = PAIR_COLS;
  const c = PROMO_COLS;
  return [
    {
      name: PAIR_TABLE,
      rows: [
        [p.trigger, p.suggest, p.kind, p.pitch, p.priority, p.enabled],
        [EXAMPLE_SKUS[0], EXAMPLE_SKUS[1], 'Upsell', 'Bạn lấy thêm sản phẩm này để dùng đủ bộ nhé', '1', 'FALSE'],
        [EXAMPLE_SKUS[1], EXAMPLE_SKUS[0], 'Cross-sell', 'Nhiều khách mua kèm sản phẩm này, bạn cần thêm không ạ', '2', 'FALSE'],
      ],
    },
    {
      name: PROMO_TABLE,
      rows: [
        [c.name, c.pitch, c.products, c.offer, c.from, c.to, c.channels, c.stores, c.enabled],
        ['Chương trình ví dụ', 'Tuần này đang có ưu đãi cho sản phẩm này', EXAMPLE_SKUS.join(', '), 'Giảm 10%', '2026-01-01', '2026-01-31', 'Facebook, Zalo', '', 'FALSE'],
      ],
    },
    {
      name: GUIDE_SHEET,
      rows: [
        ['Mục', 'Cách điền'],
        ['Cách dùng', `Tải file này lên Google Sheets (Tệp, Nhập) hoặc tạo hai bảng giống thế trên Lark Base. Giữ đúng tên hai trang tính “${PAIR_TABLE}” và “${PROMO_TABLE}” (chữ và dấu), hàng đầu là tên cột. Xoá dòng ví dụ rồi điền dữ liệu của bạn. Trang này chỉ để đọc.`],
        ['Chia sẻ', 'Google Sheets: bấm Chia sẻ, ở “Quyền truy cập chung” chọn “Bất kỳ ai có đường liên kết”, quyền Người xem. Lark Base: chia sẻ cho ứng dụng Lark của botHub với quyền xem. botHub chỉ đọc, không sửa bảng của bạn.'],
        [`${p.trigger} và ${p.suggest}`, 'Mã SKU của sản phẩm trên Sapo. Mỗi ô một mã. Mã không có trên Sapo thì dòng bị loại và hiện ở mục “Dòng cần sửa”.'],
        [p.kind, 'Chọn Upsell (gợi ý bản tốt hơn) hoặc Cross-sell (gợi ý mua kèm).'],
        [p.pitch, 'Câu bot hoặc nhân viên nói với khách. Tối đa 500 ký tự.'],
        [p.priority, 'Số nguyên từ 1, số nhỏ hiện trước. Để trống là 99.'],
        [c.name, 'Tên chương trình, để bạn nhận ra. Tối đa 200 ký tự.'],
        [c.pitch, 'Câu nói với khách về chương trình. Tối đa 500 ký tự.'],
        [c.products, 'Các mã SKU áp dụng, ngăn bằng dấu phẩy. Để trống thì chương trình áp dụng cho mọi sản phẩm (chỉ thẻ gợi ý của nhân viên; bot báo giá chỉ dùng chương trình có ghi sản phẩm).'],
        [c.offer, 'Nội dung ưu đãi bot được phép nói, ví dụ “Giảm 10%” hoặc “Giá 299.000đ”. Tối đa 300 ký tự.'],
        [`${c.from} và ${c.to}`, 'Ngày dạng dd/mm/yyyy hoặc yyyy-mm-dd (ví dụ 31/01/2026 hoặc 2026-01-31), tính cả hai đầu. Trên Google Sheets nên đặt cột ở định dạng Văn bản thuần túy để Google không đổi kiểu ngày.'],
        [c.channels, `Để trống là áp dụng cho mọi gian của bot. Có ghi thì chỉ các kênh đó, ngăn bằng dấu phẩy: ${CHANNEL_LABELS.join(', ')}. Thẻ gợi ý của nhân viên và ghi nhận doanh số chỉ có ở Facebook, Instagram, Zalo; Shopee, TikTok chỉ dành cho bot báo giá.`],
        [c.stores, 'Tên cửa hàng Sapo hoặc tên gian, ngăn bằng dấu phẩy. Để trống là mọi cửa hàng.'],
        [p.enabled, 'Ghi TRUE, x hoặc có để bật; để trống hoặc FALSE là tắt. Trên Google Sheets dùng hộp kiểm (Chèn, Hộp kiểm). Dòng chưa bật thì chưa ai thấy.'],
      ],
    },
  ];
}
