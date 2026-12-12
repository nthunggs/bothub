// Kênh nhận tin của gian (pages.channel_kind). Giá trị cũ 'pancake' còn trong ràng buộc của DB (gian nhận tin qua Pancake trước đây)
// nhưng không còn đường xử lý nào, nên không nằm trong danh sách nhận từ API.
export const CHANNEL_KINDS = ['meta', 'zalo_oa', 'tiktok', 'shopee', 'threads', 'google', 'whatsapp_qr'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export function isChannelKind(v: unknown): v is ChannelKind {
  return typeof v === 'string' && (CHANNEL_KINDS as readonly string[]).includes(v);
}
