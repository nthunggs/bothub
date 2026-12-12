// Hội thoại đã có số điện thoại mà chưa có địa chỉ: tra khách trên Sapo theo số, có hồ sơ thì ghi địa chỉ mặc định vào cột Thông tin
// (duyệt 07/12/2026). Không đồng bộ, không lưu thêm bảng: mỗi hội thoại chỉ tra một lần, đánh dấu ở conversations.sapo_addr_checked_at.
// Không ghi đè địa chỉ nhân viên đã nhập. Mỗi lượt vài hội thoại để nhẹ cho Sapo; Sapo lỗi thì dừng lượt, phút sau làm tiếp.
import { query } from '../db/index.js';
import { fillAddress } from '../inbox/customer-phone.js';
import type { SapoCustomerProfile } from '../lib/sapo/client.js';

export const ADDRESS_FILL_BATCH = 5;

export interface AddressStore {
  botIds: number[];
  /** Hồ sơ khách Sapo có đúng số này (kèm các địa chỉ, địa chỉ mặc định đứng đầu) */
  profiles?: (phone: string) => Promise<SapoCustomerProfile[]>;
}

/** Địa chỉ dùng để điền: của hồ sơ có nhiều đơn nhất trong các hồ sơ trùng số, lấy địa chỉ mặc định. Không có thì null. */
export function pickAddress(profiles: SapoCustomerProfile[]): string | null {
  const best = [...profiles].filter((p) => p.addresses.length > 0).sort((a, b) => b.orders_count - a.orders_count)[0];
  return best?.addresses[0]?.trim() || null;
}

export async function fillAddressesFromSapo(stores: AddressStore[], limit = ADDRESS_FILL_BATCH): Promise<{ checked: number; filled: number }> {
  let checked = 0;
  let filled = 0;
  for (const s of stores) {
    if (!s.profiles || !s.botIds.length || checked >= limit) continue;
    const rows = await query<{ id: string; phone: string }>(
      `SELECT c.id, c.customer_phone AS phone FROM conversations c JOIN pages p ON p.id = c.page_id
        WHERE p.bot_id = ANY($1::bigint[]) AND c.has_phone AND c.customer_phone ~ '^0[0-9]{9}$'
          AND COALESCE(c.customer_address, '') = '' AND c.sapo_addr_checked_at IS NULL
        ORDER BY c.last_message_at DESC NULLS LAST LIMIT $2`,
      [s.botIds, limit - checked],
    );
    for (const r of rows) {
      // Sapo lỗi (mạng, quá giới hạn): ném lên, không đánh dấu, lượt sau tra lại
      const address = pickAddress(await s.profiles(r.phone));
      if (address && (await fillAddress(Number(r.id), address))) filled++;
      await query('UPDATE conversations SET sapo_addr_checked_at = now() WHERE id = $1', [r.id]);
      checked++;
    }
  }
  return { checked, filled };
}
