// Mã truy cập Threads của từng tài khoản: lưu mã hoá ở channel_credentials kind 'threads', account_id = mã người dùng Threads (cũng là
// pages.external_id của gian). Mã dài hạn sống 60 ngày; vòng nền gia hạn khi còn dưới REFRESH_BEFORE_MS. info giữ tên tài khoản
// và trạng thái đồng bộ (lần nhập đầu xong lúc nào, lần đồng bộ cuối, lỗi gần nhất), không giữ nội dung.
import { decrypt, encrypt } from '../../lib/crypto.js';
import { one, query } from '../../db/index.js';
import { refreshThreadsToken, type ThreadsDeps } from './api.js';

/** Gia hạn khi mã còn dưới 15 ngày (Threads chỉ cho gia hạn mã đã sống ít nhất 24 giờ). */
export const REFRESH_BEFORE_MS = 15 * 86_400_000;
const MIN_AGE_MS = 86_400_000;

export interface ThreadsInfo {
  username?: string | null;
  name?: string | null;
  initial_done_at?: string | null;
  synced_at?: string | null;
  sync_error?: string | null;
  refreshed_at?: string | null;
}

export interface ThreadsLogin {
  userId: string;
  token: string;
  expiresAt: Date | null;
  info: ThreadsInfo;
}

export async function saveThreadsLogin(userId: string, token: string, expiresAt: Date, info: ThreadsInfo): Promise<void> {
  await query(
    `INSERT INTO channel_credentials (kind, account_id, token_enc, expires_at, info, meta_app_id) VALUES ('threads', $1, $2, $3, $4::jsonb, NULL)
     ON CONFLICT (kind, account_id, meta_app_id) DO UPDATE SET token_enc=EXCLUDED.token_enc, expires_at=EXCLUDED.expires_at,
       info = COALESCE(channel_credentials.info, '{}'::jsonb) || EXCLUDED.info, updated_at=now()`,
    [userId, encrypt(token), expiresAt, JSON.stringify({ ...info, refreshed_at: new Date().toISOString() })],
  );
}

export async function threadsLogin(userId: string): Promise<ThreadsLogin | null> {
  const r = await one<{ token_enc: string; expires_at: Date | null; info: ThreadsInfo | null }>(
    "SELECT token_enc, expires_at, info FROM channel_credentials WHERE kind='threads' AND account_id=$1 AND meta_app_id IS NULL",
    [userId],
  );
  if (!r) return null;
  try {
    return { userId, token: decrypt(r.token_enc), expiresAt: r.expires_at ? new Date(r.expires_at) : null, info: r.info ?? {} };
  } catch {
    // Khoá máy chủ đổi: coi như chưa nối
    return null;
  }
}

/** Ghi thêm trạng thái đồng bộ vào info (gộp, không xoá khoá khác). */
export async function patchThreadsInfo(userId: string, patch: ThreadsInfo): Promise<void> {
  await query("UPDATE channel_credentials SET info = COALESCE(info, '{}'::jsonb) || $2::jsonb, updated_at=now() WHERE kind='threads' AND account_id=$1 AND meta_app_id IS NULL", [userId, JSON.stringify(patch)]);
}

export async function deleteThreadsLogin(userId: string): Promise<boolean> {
  return (await query("DELETE FROM channel_credentials WHERE kind='threads' AND account_id=$1 RETURNING 1", [userId])).length > 0;
}

/** Mã sắp hết hạn và đủ tuổi thì gia hạn; lỗi thì giữ mã cũ (còn chạy tới khi hết hạn). Trả mã đang dùng được. */
export async function freshThreadsToken(login: ThreadsLogin, now = Date.now(), deps: ThreadsDeps = {}): Promise<string> {
  if (!login.expiresAt || login.expiresAt.getTime() - now > REFRESH_BEFORE_MS) return login.token;
  const last = Date.parse(login.info.refreshed_at ?? '');
  if (Number.isFinite(last) && now - last < MIN_AGE_MS) return login.token;
  try {
    const r = await refreshThreadsToken(login.token, deps);
    await saveThreadsLogin(login.userId, r.token, r.expiresAt, {});
    return r.token;
  } catch {
    return login.token;
  }
}
