// Kiểu dữ liệu dùng chung giữa server, worker, eval và web (web copy lại phần cần dùng).
import { z } from 'zod';

export type Mode = 'off' | 'draft' | 'auto';
export type Platform = 'facebook' | 'instagram' | 'tiktok' | 'tiktok_shop' | 'shopee' | 'zalo_oa' | 'threads' | 'whatsapp' | 'zalo_personal' | 'whatsapp_qr' | 'google' | 'other';
export type Source = 'inbox' | 'comment' | 'private_reply';
export type KbSection = 'admin' | 'mission' | 'template' | 'policy' | 'product' | 'banned' | 'handoff_rule' | 'tone' | 'comment';

export const KB_SECTIONS: KbSection[] = ['admin', 'mission', 'template', 'policy', 'product', 'banned', 'handoff_rule', 'tone', 'comment'];
/** Mục "Bình luận": cách xử lý bình luận công khai dưới bài đăng. Bot có dòng ở mục này thì làm theo sổ tay, chưa có thì dùng cách mặc định trong mã. */
export const COMMENT_SECTION: KbSection = 'comment';
/** Mục "Quản trị": quy định của Quản trị, bot đọc trước và ưu tiên hơn các mục khác; chỉ Quản trị thêm, sửa. */
export const ADMIN_SECTION: KbSection = 'admin';
/** Mục mà phần học hằng tuần được đề xuất dòng mới: mọi mục trừ Quản trị và Bình luận (quy định của Quản trị và cách đáp bình luận công khai không do AI đề xuất). */
export const LEARNABLE_SECTIONS: KbSection[] = KB_SECTIONS.filter((s) => s !== ADMIN_SECTION && s !== COMMENT_SECTION);

/** Số tiền AI ghi: số, hoặc chuỗi kiểu "620.000đ"; không đọc được thì null */
function priceInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  if (typeof v === 'string' && /^\d[\d.,\s]*(?:đ|₫|vnd|vnđ)?$/i.test(v.trim())) return Number(v.replace(/\D/g, ''));
  return null;
}

/**
 * Đưa gia_nhac_toi về đúng mẫu [{ san_pham, gia_vnd }]. Có model không theo mẫu chặt mà trả dãy số trần ([620000]) hoặc giá dạng chuỗi
 * (đo 09/12/2026 với một model sau bộ định tuyến AI): trước đây cả lượt bị bỏ vì "JSON sai mẫu" và hội thoại bị chuyển nhân viên.
 * Giá vẫn được lưới chặn so với kết quả công cụ như thường; phần tử không đọc được thì để nguyên cho mẫu báo sai.
 */
export function normalizeClaimedPrices(v: unknown): unknown {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return v;
  return v.map((item) => {
    const bare = priceInt(item);
    if (bare !== null) return { san_pham: '', gia_vnd: bare };
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const o = item as Record<string, unknown>;
      const n = priceInt(o.gia_vnd ?? o.gia ?? o.price);
      const name = o.san_pham ?? o.ten ?? o.name;
      return { san_pham: typeof name === 'string' ? name : '', gia_vnd: n ?? o.gia_vnd };
    }
    return item;
  });
}

/** Mẫu trả lời bắt buộc của AI. Bot chỉ dùng câu trả lời sau khi qua lưới chặn. */
export const AiReplySchema = z.object({
  tra_loi: z.string().describe('Câu trả lời gửi khách, tiếng Việt, ngắn gọn'),
  gia_nhac_toi: z
    .preprocess(normalizeClaimedPrices, z.array(z.object({ san_pham: z.string(), gia_vnd: z.number().int() })))
    .describe('Mọi mức giá có nhắc trong câu trả lời, lấy từ công cụ tra cứu'),
  do_chac: z.enum(['cao', 'vua', 'thap']),
  can_nhan_vien: z.boolean(),
  ly_do: z.string().describe('Vì sao chuyển nhân viên hoặc vì sao chắc/không chắc, 1 câu'),
});
export type AiReply = z.infer<typeof AiReplySchema>;

/** JSON Schema tương ứng, gửi cho API (structured outputs). */
export const AI_REPLY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tra_loi', 'gia_nhac_toi', 'do_chac', 'can_nhan_vien', 'ly_do'],
  properties: {
    tra_loi: { type: 'string' },
    gia_nhac_toi: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['san_pham', 'gia_vnd'],
        properties: { san_pham: { type: 'string' }, gia_vnd: { type: 'integer' } },
      },
    },
    do_chac: { type: 'string', enum: ['cao', 'vua', 'thap'] },
    can_nhan_vien: { type: 'boolean' },
    ly_do: { type: 'string' },
  },
} as const;

/** Kết quả tra giá và tồn kho (chuẩn hoá từ Sapo hoặc POSCake). */
export interface PriceLookupItem {
  sku: string;
  name: string; // tên đầy đủ gồm vị, size
  price_vnd: number;
  stock: number | null;
  /** Mã biến thể Sapo (chỉ nguồn Sapo): để gắn CTKM của bot */
  variant_id?: string;
}

/** Tin trong hội thoại, đã chuẩn hoá về một dạng chung. */
export interface ChatMessage {
  id: string;
  from: 'customer' | 'page' | 'staff';
  text: string;
  at: string; // ISO
  attachments?: number;
  /** Tin cũ mà tin này trả lời (người gửi bấm "Trả lời" vào tin đó): để bot biết "cái này" là gì */
  quote?: { from: 'customer' | 'page' | 'staff'; text: string };
  /** Thẻ của sàn (sản phẩm, đơn hàng…) không có chữ: chờ đổi thành câu mô tả (platform-cards.ts); chỉ có khi bật đọc thẻ */
  card?: { kind: string; product_id?: string; order_id?: string };
}

export interface GuardResult {
  ok: boolean;
  reasons: string[];
}

export interface PageConfig {
  id: number;
  /** Tên cột cũ: giờ là mã ngoài của gian (mã page trên nền tảng hoặc mã do kênh đặt) */
  pancake_page_id: string;
  name: string;
  platform: Platform;
  bot_id: number | null;
  enabled: boolean;
  mode_inbox: Mode;
  mode_comment: Mode;
  mode_private_reply: Mode;
  /** Bot tư vấn và tạo đơn (thử): Quản trị bật cho từng gian, mặc định tắt. Thiếu = tắt. */
  order_bot?: boolean;
}

export interface KbItem {
  id: number;
  bot_id: number;
  section: KbSection;
  title: string;
  body: string;
  keywords: string[];
  status: 'active' | 'disabled';
}
