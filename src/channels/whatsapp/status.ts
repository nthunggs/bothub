// Trạng thái gửi của tin đã đi qua WhatsApp (webhook statuses) và tên khách đồng bộ từ danh bạ app điện thoại.
import { query } from '../../db/index.js';
import { classifyWhatsappError } from './send.js';
import { log } from '../../server/logger.js';
import type { WhatsappAccountUpdate, WhatsappContactName, WhatsappStatus } from './parse.js';

/**
 * Cập nhật send_status theo mã tin đã lưu, chỉ với tin của đúng gian WhatsApp.
 * sent/delivered/read: tin đang gửi hoặc không rõ kết quả thành "đã gửi" (xoá cờ cần kiểm nếu không còn tin không rõ).
 * failed: ghi lỗi và báo nhân viên kiểm. Trạng thái đến lệch thứ tự không kéo tin đã lỗi về lại "đã gửi".
 */
export async function applyWhatsappStatus(s: WhatsappStatus): Promise<void> {
  const failed = s.status === 'failed';
  const error = failed ? classifyWhatsappError(400, s.errorCode, undefined).error : null;
  const rows = await query<{ conversation_id: number }>(
    `UPDATE messages m SET send_status=$3, send_error=$4
     FROM conversations c JOIN pages p ON p.id = c.page_id
     WHERE m.external_id=$1 AND c.id = m.conversation_id AND m.sender <> 'customer'
       AND p.channel_kind='meta' AND p.platform='whatsapp' AND p.external_id=$2
       AND (CASE WHEN $5::boolean THEN m.send_status IS DISTINCT FROM 'failed' ELSE m.send_status IN ('sending','unknown') END)
     RETURNING m.conversation_id`,
    [s.messageId, s.account, failed ? 'failed' : 'sent', error, failed],
  );
  for (const r of rows) {
    if (failed) {
      await query('UPDATE conversations SET needs_check=true, needs_check_note=$2, updated_at=now() WHERE id=$1', [r.conversation_id, 'WhatsApp báo tin không tới khách, kiểm rồi gửi lại']);
    } else {
      await query("UPDATE conversations SET needs_check=false, needs_check_note=NULL WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id=$1 AND send_status='unknown')", [r.conversation_id]);
    }
  }
}

/** Tên trong danh bạ app điện thoại cho hội thoại đã có mà chưa có tên (không đè tên đã có). */
export async function applyWhatsappContacts(list: WhatsappContactName[]): Promise<void> {
  const byAccount = new Map<string, WhatsappContactName[]>();
  for (const c of list) byAccount.set(c.account, [...(byAccount.get(c.account) ?? []), c]);
  for (const [account, items] of byAccount) {
    await query(
      `UPDATE conversations c SET customer_name = v.name
       FROM pages p, unnest($2::text[], $3::text[]) AS v(wa_id, name)
       WHERE p.id = c.page_id AND p.channel_kind='meta' AND p.platform='whatsapp' AND p.external_id=$1
         AND c.external_id = 'm:' || v.wa_id AND c.customer_name IS NULL`,
      [account, items.map((i) => i.waId), items.map((i) => i.name)],
    );
  }
}

/**
 * account_update: PARTNER_REMOVED (chủ số gỡ "Business Platform" trên app điện thoại, hoặc hệ thống ngắt) → mọi gian WhatsApp của tài khoản đó
 * chuyển "ngắt kết nối" (token không còn dùng được, nhân viên nối lại bằng Embedded Signup). Loại khác chỉ ghi nhật ký.
 * Tài khoản WhatsApp xác định qua waba_id lưu cùng token (channel_credentials.info).
 */
export async function applyWhatsappAccountUpdate(u: WhatsappAccountUpdate): Promise<void> {
  if (u.event !== 'PARTNER_REMOVED') {
    log.info({ waba: u.wabaId, event: u.event }, 'WhatsApp account_update');
    return;
  }
  const rows = await query<{ id: number }>(
    `UPDATE pages SET connect_status='disconnected'
     WHERE channel_kind='meta' AND platform='whatsapp'
       AND external_id IN (SELECT account_id FROM channel_credentials WHERE kind='meta' AND info->>'waba_id' = $1)
     RETURNING id`,
    [u.wabaId],
  );
  log.warn({ waba: u.wabaId, pages: rows.map((r) => Number(r.id)), reason: u.reason ?? null, initiatedBy: u.initiatedBy ?? null }, 'WhatsApp báo gỡ Business Platform (PARTNER_REMOVED), gian chuyển ngắt kết nối');
}
