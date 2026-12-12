// Quét số điện thoại và email trong tin khách khi cần (lúc mở danh sách), không đụng vào đường ghi tin của hộp thư.
// Hội thoại nào có tin khách mới hơn lần quét trước (so theo created_at của tin) hoặc chưa quét lần nào thì được quét lại.
import { query } from '../../db/index.js';
import { latestBirthday } from './birthday-detect.js';
import { latestContact } from './contact-detect.js';

const BATCH = 200;
const MAX_BATCHES = 5;

export interface SyncScope {
  /** Mệnh đề lọc bảng pages (bí danh p) theo phạm vi người dùng, đã đánh số tham số từ 1 */
  scopeSql: string;
  scopeParams: unknown[];
  /** Chỉ quét một hội thoại */
  conversationId?: number;
}

/** Quét tối đa MAX_BATCHES x BATCH hội thoại cần quét trong phạm vi. Trả số hội thoại đã quét. */
export async function syncContacts(scope: SyncScope): Promise<number> {
  let done = 0;
  for (let b = 0; b < MAX_BATCHES; b++) {
    const idParam = scope.scopeParams.length + 1;
    const stale = await query<{ id: number }>(
      `SELECT c.id FROM conversations c JOIN pages p ON p.id = c.page_id
       WHERE ${scope.scopeSql} AND (${scope.conversationId ? `c.id = $${idParam}` : 'TRUE'})
         AND ((c.contact_scanned_at IS NULL AND c.last_customer_at IS NOT NULL)
              OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'customer' AND m.created_at > c.contact_scanned_at))
       LIMIT ${BATCH}`,
      scope.conversationId ? [...scope.scopeParams, scope.conversationId] : scope.scopeParams,
    );
    if (!stale.length) break;
    const ids = stale.map((r) => Number(r.id));
    // Mốc quét của mỗi hội thoại = created_at lớn nhất trong các tin đã đọc (không lấy now(): tin ghi xong muộn nhưng created_at nhỏ hơn sẽ bị bỏ sót)
    const msgs = await query<{ conversation_id: number; text: string; created_at: string }>(
      "SELECT conversation_id, text, created_at::text AS created_at FROM messages WHERE conversation_id = ANY($1::bigint[]) AND sender = 'customer' ORDER BY conversation_id, at, id",
      [ids],
    );
    const byConv = new Map<number, string[]>();
    const lastSeen = new Map<number, string>();
    for (const m of msgs) {
      const k = Number(m.conversation_id);
      const prev = lastSeen.get(k);
      if (!prev || m.created_at > prev) lastSeen.set(k, m.created_at);
      if (!m.text) continue;
      const arr = byConv.get(k);
      if (arr) arr.push(m.text);
      else byConv.set(k, [m.text]);
    }
    const phones: (string | null)[] = [];
    const emails: (string | null)[] = [];
    const birthdays: (string | null)[] = [];
    const marks: (string | null)[] = [];
    for (const id of ids) {
      const r = latestContact(byConv.get(id) ?? []);
      phones.push(r.phone);
      emails.push(r.email);
      birthdays.push(latestBirthday(byConv.get(id) ?? []));
      marks.push(lastSeen.get(id) ?? null);
    }
    await query(
      // Số nhân viên nhập tay (nguồn 'staff') luôn giữ. Không thấy số trong tin nhắn thì giữ số đã điền từ đơn Sapo (nguồn 'sapo');
      // thấy số thì số trong tin thắng và bỏ dấu nguồn
      `UPDATE conversations c SET
         customer_phone = CASE WHEN c.customer_phone_source = 'staff' OR (x.phone IS NULL AND c.customer_phone_source = 'sapo') THEN c.customer_phone ELSE x.phone END,
         has_phone = (CASE WHEN c.customer_phone_source = 'staff' OR (x.phone IS NULL AND c.customer_phone_source = 'sapo') THEN c.customer_phone ELSE x.phone END IS NOT NULL),
         customer_phone_source = CASE WHEN c.customer_phone_source = 'staff' OR x.phone IS NULL THEN c.customer_phone_source ELSE NULL END,
         customer_email = COALESCE(x.email, c.customer_email),
         -- Ngày sinh chỉ điền vào ô trống và chỉ ở gian bật 'auto_save_birthday'; giá trị nhân viên đã nhập hay sửa thì giữ
         customer_birthday = CASE WHEN x.birthday IS NOT NULL AND COALESCE(c.customer_birthday, '') = ''
                                   AND EXISTS (SELECT 1 FROM page_settings s WHERE s.page_id = c.page_id AND s.key = 'auto_save_birthday' AND s.value = 'true'::jsonb)
                                  THEN x.birthday ELSE c.customer_birthday END,
         contact_scanned_at = COALESCE(x.mark::timestamptz, now())
       FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[]) AS x(id, phone, email, mark, birthday) WHERE c.id = x.id`,
      [ids, phones, emails, marks, birthdays],
    );
    done += ids.length;
    if (scope.conversationId || ids.length < BATCH) break;
  }
  return done;
}

/** Tin mới nhất đã thấy ở lần quét trước, theo phạm vi người dùng: danh sách hỏi lại vài giây một lần, chỉ quét khi có tin mới. */
const lastSeenMsg = new Map<string, string>();

/** Như syncContacts nhưng bỏ qua khi từ lần quét trước của phạm vi này chưa có tin nào mới (tra max(id) theo khoá chính, rất nhẹ). */
export async function syncContactsIfNew(scope: SyncScope): Promise<number> {
  const key = `${scope.scopeSql}|${JSON.stringify(scope.scopeParams)}`;
  const top = (await query<{ id: string | null }>('SELECT max(id)::text AS id FROM messages'))[0]?.id ?? '0';
  if (lastSeenMsg.get(key) === top) return 0;
  const done = await syncContacts(scope);
  if (lastSeenMsg.size > 1000) lastSeenMsg.clear();
  lastSeenMsg.set(key, top);
  return done;
}

/** Chỉ dùng trong bài kiểm: bài kiểm xoá bảng và đánh số lại từ đầu nên mốc max(id) cũ không còn đúng. */
export function resetContactSyncMarks(): void {
  lastSeenMsg.clear();
}
