// Ghi nhật ký thao tác. Không bao giờ truyền khoá hay mật khẩu vào before/after.
import { query } from '../db/index.js';
import { log } from './logger.js';

export async function audit(
  userId: number | null,
  action: string,
  entity: string,
  entityId: string | number | null,
  before?: unknown,
  after?: unknown,
): Promise<void> {
  try {
    await query('INSERT INTO audit_log (user_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,$5,$6)', [
      userId,
      action,
      entity,
      entityId === null ? null : String(entityId),
      before === undefined ? null : JSON.stringify(before),
      after === undefined ? null : JSON.stringify(after),
    ]);
  } catch (e) {
    log.error({ err: (e as Error).message, action }, 'Không ghi được nhật ký thao tác');
  }
}

/** Chỉ giữ các khoá thay đổi để nhật ký gọn: trả {before, after} của đúng những khoá đó. */
export function diff(oldRow: Record<string, unknown>, patch: Record<string, unknown>): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (JSON.stringify(oldRow[k]) !== JSON.stringify(v)) {
      before[k] = oldRow[k];
      after[k] = v;
    }
  }
  return { before, after };
}
