// Mục sổ tay: nhóm theo thứ tự bot đọc, lời giải thích bot dùng mục đó thế nào, nhãn ô tên và gợi ý từ khoá.
import type { KbSection } from '../../types';
import { SECTION_LABELS, TEMPLATE_MIN_KEYWORDS } from './notebook-md';

export interface SectionInfo {
  label: string;
  /** Mục này để làm gì, một câu */
  what: string;
  /** Bot dùng mục này lúc nào, thế nào */
  use: string;
  titleLabel: string;
  titlePlaceholder: string;
  /** Nhãn ô từ khoá và gợi ý; từ khoá mỗi mục có tác dụng khác nhau */
  keywordLabel: string;
  keywordHint: string;
}

const kwSearch = 'Không bắt buộc. Bot tạo đơn tìm trong sổ tay theo tên dòng và các từ khoá này.';

export const SECTION_INFO: Record<KbSection, SectionInfo> = {
  admin: {
    label: SECTION_LABELS.admin,
    what: 'Quy định của Quản trị. Chỉ Quản trị thêm, sửa.',
    use: 'Bot đọc mục này đầu tiên. Khi các mục khác nói khác, bot làm theo mục này.',
    titleLabel: 'Tên quy định',
    titlePlaceholder: 'Ví dụ: Không hứa ngày giao cụ thể',
    keywordLabel: 'Từ khoá',
    keywordHint: kwSearch,
  },
  mission: {
    label: SECTION_LABELS.mission,
    what: 'Việc chính của bot, viết bằng câu thường.',
    use: 'Bot đọc để biết mình là ai và cần giúp khách việc gì.',
    titleLabel: 'Tên nhiệm vụ',
    titlePlaceholder: 'Ví dụ: Tư vấn và chốt đơn',
    keywordLabel: 'Từ khoá',
    keywordHint: kwSearch,
  },
  tone: {
    label: SECTION_LABELS.tone,
    what: 'Cách xưng hô, độ dài câu, mức thân mật.',
    use: 'Mọi câu bot soạn đều theo giọng văn ở đây.',
    titleLabel: 'Tên mục',
    titlePlaceholder: 'Ví dụ: Xưng em, gọi anh chị',
    keywordLabel: 'Từ khoá',
    keywordHint: kwSearch,
  },
  comment: {
    label: SECTION_LABELS.comment,
    what: 'Cách bot xử lý bình luận công khai dưới bài đăng: loại nào trả lời, loại nào đáp vui và theo giọng nào, loại nào chuyển nhân viên, loại nào bỏ qua.',
    use: 'Bot chỉ dùng mục này khi trả lời bình luận. Mục còn trống thì bot theo cách mặc định: hỏi thì trả lời, vui thì đáp một câu, phàn nàn thì chuyển nhân viên, còn lại bỏ qua.',
    titleLabel: 'Tên quy định',
    titlePlaceholder: 'Ví dụ: Bình luận vui thì đáp một câu',
    keywordLabel: 'Từ khoá',
    keywordHint: kwSearch,
  },
  policy: {
    label: SECTION_LABELS.policy,
    what: 'Giao hàng, đổi trả, khuyến mãi, thanh toán.',
    use: 'Bot trả lời câu hỏi về chính sách theo đúng các dòng này, không tự đặt ra.',
    titleLabel: 'Tên chính sách',
    titlePlaceholder: 'Ví dụ: Đổi trả trong 7 ngày',
    keywordLabel: 'Từ khoá',
    keywordHint: kwSearch,
  },
  product: {
    label: SECTION_LABELS.product,
    what: 'Mô tả, công dụng, cách dùng sản phẩm.',
    use: 'Bot dùng khi tư vấn sản phẩm cho khách.',
    titleLabel: 'Tên sản phẩm',
    titlePlaceholder: 'Ví dụ: Cách pha whey',
    keywordLabel: 'Từ khoá',
    keywordHint: kwSearch,
  },
  banned: {
    label: SECTION_LABELS.banned,
    what: 'Điều bot không bao giờ được nói.',
    use: 'Bản nháp có chứa cụm bị chặn thì không được gửi. Dòng không có cụm nào thì bot chặn đúng tên dòng.',
    titleLabel: 'Điều cấm',
    titlePlaceholder: 'Ví dụ: Cam kết chữa khỏi bệnh',
    keywordLabel: 'Cụm bị chặn',
    keywordHint: 'Gõ từng cụm rồi bấm Enter. Để trống thì bot chặn đúng tên dòng.',
  },
  handoff_rule: {
    label: SECTION_LABELS.handoff_rule,
    what: 'Mỗi luật một câu, tối đa khoảng 20 luật.',
    use: 'Gặp trường hợp trong mục này, bot dừng và chuyển cho nhân viên.',
    titleLabel: 'Luật',
    titlePlaceholder: 'Ví dụ: Khách chỉ gửi icon hoặc ảnh',
    keywordLabel: 'Từ khoá',
    keywordHint: 'Không bắt buộc, để ghi nhớ các cách khách hay nói.',
  },
  template: {
    label: SECTION_LABELS.template,
    what: 'Câu khách hay hỏi và câu trả lời chuẩn.',
    use: `Dòng có từ ${TEMPLATE_MIN_KEYWORDS} từ khoá trở lên: khi tin khách trúng ít nhất ${TEMPLATE_MIN_KEYWORDS} từ khoá và gần giống câu khách hỏi, bot gửi nguyên văn nội dung, không qua AI. Các dòng còn lại bot chỉ đọc để tham khảo khi tự soạn.`,
    titleLabel: 'Câu khách hỏi',
    titlePlaceholder: 'Ví dụ: Shop có giao hàng tận nơi không?',
    keywordLabel: 'Từ khoá để tự gửi',
    keywordHint: `Gõ từng từ khoá rồi bấm Enter. Cần ít nhất ${TEMPLATE_MIN_KEYWORDS} từ khoá thì câu này mới tự gửi nguyên văn.`,
  },
};

/** Nhóm mục ở cột trái, theo đúng thứ tự bot đọc sổ tay. */
export const SECTION_GROUPS: { label: string; sections: KbSection[] }[] = [
  { label: 'Cách bot làm việc', sections: ['admin', 'mission', 'tone', 'comment'] },
  { label: 'Kiến thức', sections: ['policy', 'product'] },
  { label: 'Giới hạn', sections: ['banned', 'handoff_rule'] },
  { label: 'Trả lời sẵn', sections: ['template'] },
];
