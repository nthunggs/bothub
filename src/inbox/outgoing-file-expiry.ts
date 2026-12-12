// Tệp nhân viên, bot gửi đi còn nằm trên máy chủ botHub có hạn giữ theo kênh, tính từ lúc tạo: WhatsApp (QR và Cloud API) 7 ngày, các kênh khác 30 ngày.
// Kênh lấy lại được link tệp của nền tảng thì lượt đổi link hằng đêm (platform-image-sweep) đổi tin sang link nền tảng và xoá bản trên máy chủ trước hạn này;
// còn lại tới hạn thì bị xoá ở đây.
// Quá hạn: bỏ dòng outgoing_attachments (tệp trên đĩa trở thành tệp mồ côi và được dọn ngay lượt sau ở file-sweep) và đổi phần tử đính kèm của tin
// thành nhãn "đã hết hạn lưu"; tin nhắn vẫn giữ. Chạy lại nhiều lần không lỗi. Không ghi tên tệp hay nội dung ra log.
import { query, withTx } from '../db/index.js';

/** Hạn giữ tệp gửi đi trên máy chủ (ngày) của WhatsApp; không phụ thuộc retention_days của tin nhắn */
export const WHATSAPP_FILE_KEEP_DAYS = 7;
/** Hạn giữ tệp gửi đi trên máy chủ (ngày) của các kênh còn lại khi chưa đổi được sang link của nền tảng */
export const OTHER_FILE_KEEP_DAYS = 30;
export const WHATSAPP_PLATFORMS = ['whatsapp', 'whatsapp_qr'] as const;

/** Hạn giữ (ngày) theo nền tảng của gian */
export const keepDaysFor = (platform: string): number => ((WHATSAPP_PLATFORMS as readonly string[]).includes(platform) ? WHATSAPP_FILE_KEEP_DAYS : OTHER_FILE_KEEP_DAYS);

/** Biểu thức SQL hạn giữ (ngày) theo cột nền tảng của gian (bí danh `p`) */
export const KEEP_DAYS_SQL = `(CASE WHEN p.platform = ANY(ARRAY['whatsapp','whatsapp_qr']) THEN ${WHATSAPP_FILE_KEEP_DAYS} ELSE ${OTHER_FILE_KEEP_DAYS} END)`;
/** Hạn giữ ảnh của đợt gửi hàng loạt (bí danh `b`): chỉ gửi qua WhatsApp thì 7 ngày, có kênh khác thì 30 ngày */
export const BROADCAST_KEEP_DAYS_SQL = `(CASE WHEN EXISTS (SELECT 1 FROM pages p WHERE p.id = ANY(b.page_ids) AND NOT p.platform = ANY(ARRAY['whatsapp','whatsapp_qr'])) THEN ${OTHER_FILE_KEEP_DAYS} ELSE ${WHATSAPP_FILE_KEEP_DAYS} END)`;
/** Phần FROM chung: tệp gửi đi kèm nền tảng của gian (bí danh a, m, c, p) */
const FROM_SQL = 'outgoing_attachments a JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id';
const BATCH = 500;
const MAX_BATCHES = 40;

interface Row {
  id: string;
  message_id: string;
  position: number;
  file_name: string;
  keep_days: number;
}

interface Element {
  type?: string;
  file_id?: string;
  [k: string]: unknown;
}

export interface ExpiryResult {
  files: number;
  messages: number;
}

/** Số tệp gửi đi đã quá hạn (chỉ đếm, không đổi gì) */
export async function countExpiredOutgoing(): Promise<number> {
  const r = await query<{ n: string }>(`SELECT count(*)::text AS n FROM ${FROM_SQL} WHERE a.created_at < now() - make_interval(days => ${KEEP_DAYS_SQL})`);
  return Number(r[0]?.n ?? 0);
}

/** Đổi từng tệp quá hạn của một tin; phần tử không còn đúng mã tệp (tin đã bị sửa) thì chỉ bỏ dòng tệp */
async function expireMessage(messageId: string, rows: Row[]): Promise<void> {
  await withTx(async (client) => {
    const cur = await client.query<{ attachments: Element[] | null }>('SELECT attachments FROM messages WHERE id=$1 FOR UPDATE', [messageId]);
    const atts = cur.rows[0]?.attachments;
    if (Array.isArray(atts)) {
      const next = atts.map((e) => (e ? { ...e } : e));
      let changed = false;
      for (const r of rows) {
        const el = next[r.position];
        if (!el || el.file_id !== r.id) continue;
        next[r.position] = { type: el.type === 'image' ? 'image' : 'file', expired: true, name: r.file_name, keep_days: r.keep_days };
        changed = true;
      }
      if (changed) await client.query('UPDATE messages SET attachments=$2::jsonb WHERE id=$1', [messageId, JSON.stringify(next)]);
    }
    await client.query('DELETE FROM outgoing_attachments WHERE id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
  });
}

export async function expireOutgoingFiles(): Promise<ExpiryResult> {
  const result: ExpiryResult = { files: 0, messages: 0 };
  for (let i = 0; i < MAX_BATCHES; i++) {
    const rows = await query<Row>(
      `SELECT a.id, a.message_id::text AS message_id, a.position, a.file_name, ${KEEP_DAYS_SQL}::int AS keep_days FROM ${FROM_SQL}
       WHERE a.created_at < now() - make_interval(days => ${KEEP_DAYS_SQL}) ORDER BY a.message_id, a.position LIMIT ${BATCH}`,
    );
    if (!rows.length) break;
    const byMessage = new Map<string, Row[]>();
    for (const r of rows) byMessage.set(r.message_id, [...(byMessage.get(r.message_id) ?? []), r]);
    for (const [messageId, group] of byMessage) {
      await expireMessage(messageId, group);
      result.files += group.length;
      result.messages += 1;
    }
    if (rows.length < BATCH) break;
  }
  return result;
}
