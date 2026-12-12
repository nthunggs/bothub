// Dọn tệp mồ côi trên đĩa của server (nơi có volume): chạy lúc khởi động rồi mỗi 6 giờ. Job dọn tin cũ và lệnh xoá gian chỉ xoá dòng DB
// (cascade bỏ outgoing_attachments), tệp tương ứng được xoá ở đây.
import { query } from '../db/index.js';
import { log } from '../server/logger.js';
import { sweepOrphanFiles } from './attachments.js';
import { BROADCAST_KEEP_DAYS_SQL, expireOutgoingFiles } from './outgoing-file-expiry.js';

const SIX_HOURS_MS = 6 * 3_600_000;

export async function runFileSweep(minAgeMs?: number): Promise<number> {
  // Tệp gửi đi quá hạn (WhatsApp 7 ngày, kênh khác 30 ngày): bỏ dòng tệp, đổi phần đính kèm của tin thành nhãn hết hạn; tệp trên đĩa thành mồ côi và được dọn ngay bên dưới
  const expired = await expireOutgoingFiles();
  if (expired.files > 0) log.info({ files: expired.files, messages: expired.messages }, 'Đã bỏ tệp gửi đi quá hạn lưu (WhatsApp 7 ngày, kênh khác 30 ngày)');
  // Ảnh của đợt gửi hàng loạt đã dừng hoặc xong quá hạn lưu tệp (7 ngày nếu chỉ gửi WhatsApp, 30 ngày nếu có kênh khác): gỡ khỏi đợt để tệp được dọn
  await query(
    `UPDATE broadcasts b SET image_id=NULL WHERE b.image_id IS NOT NULL AND b.status <> 'running' AND COALESCE(b.finished_at, b.stopped_at, b.created_at) < now() - make_interval(days => ${BROADCAST_KEEP_DAYS_SQL})`,
  );
  // Ảnh tải lên cho tin gửi hàng loạt mà không gắn vào đợt nào sau 1 ngày: bỏ dòng để tệp được dọn ngay lượt này
  await query(`DELETE FROM broadcast_uploads u WHERE u.created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM broadcasts b WHERE b.image_id = u.id)`);
  return sweepOrphanFiles(async (ids) => {
    // Ảnh của đợt gửi hàng loạt: mỗi tin có mã tệp riêng nhưng cùng một tệp trên đĩa, tệp mang mã của dòng broadcast_uploads
    const rows = await query<{ id: string }>(
      `SELECT id FROM outgoing_attachments WHERE id = ANY($1::uuid[]) UNION SELECT id FROM broadcast_uploads WHERE id = ANY($1::uuid[])
       UNION SELECT id FROM quick_reply_files WHERE id = ANY($1::uuid[]) -- ảnh, tệp gắn sẵn vào mẫu trả lời nhanh
       UNION SELECT id FROM auto_inbox_files WHERE id = ANY($1::uuid[])`, // ảnh đính kèm tin nhắn riêng của Auto inbox
      [ids],
    );
    return new Set(rows.map((r) => r.id));
  }, minAgeMs);
}

export function startFileSweep(): void {
  const tick = (): void => {
    runFileSweep()
      .then((n) => n > 0 && log.info({ removed: n }, 'Đã dọn tệp mồ côi'))
      .catch((e: Error) => log.error({ err: e.message }, 'Không dọn được tệp mồ côi'));
  };
  setTimeout(tick, 60_000).unref();
  setInterval(tick, SIX_HOURS_MS).unref();
}
