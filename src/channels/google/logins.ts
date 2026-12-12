// Mã làm mới Google lưu mã hoá trong channel_credentials (kind 'google'):
//  - account_id 'user:<sub>': lần đăng nhập của một tài khoản Google (info: sub, email, tên);
//  - account_id = external_id của gian (accounts/<a>/locations/<l>): bản sao cho gian, như token page Meta.
// Đăng nhập lại cùng tài khoản Google thì mọi dòng của tài khoản đó được thay mã mới.
import type pg from 'pg';
import { one, query } from '../../db/index.js';
import { decrypt, encrypt } from '../../lib/crypto.js';
import type { GoogleIdentity } from './oauth.js';

export const userAccountId = (sub: string): string => `user:${sub}`;

export interface GoogleLogin {
  sub: string;
  email: string | null;
  name: string | null;
  updatedAt: string;
}

/** Lưu lần đăng nhập và thay mã cho mọi gian đang dùng tài khoản Google này. Trả số gian được thay mã. */
export async function saveGoogleLogin(identity: GoogleIdentity, refreshToken: string): Promise<number> {
  const enc = encrypt(refreshToken);
  const info = JSON.stringify({ sub: identity.sub, email: identity.email, name: identity.name });
  await query(
    `INSERT INTO channel_credentials (kind, account_id, token_enc, info, meta_app_id) VALUES ('google', $1, $2, $3::jsonb, NULL)
     ON CONFLICT (kind, account_id, meta_app_id) DO UPDATE SET token_enc=EXCLUDED.token_enc, info=EXCLUDED.info, updated_at=now()`,
    [userAccountId(identity.sub), enc, info],
  );
  const rows = await query(
    `UPDATE channel_credentials SET token_enc=$2, info = COALESCE(info, '{}'::jsonb) || jsonb_build_object('email', $3::text), updated_at=now()
     WHERE kind='google' AND account_id NOT LIKE 'user:%' AND info->>'sub' = $1 RETURNING 1`,
    [identity.sub, enc, identity.email],
  );
  return rows.length;
}

/** Các tài khoản Google đã đăng nhập (không trả mã). */
export async function listGoogleLogins(): Promise<GoogleLogin[]> {
  const rows = await query<{ info: Record<string, unknown> | null; updated_at: string }>(
    "SELECT info, updated_at FROM channel_credentials WHERE kind='google' AND account_id LIKE 'user:%' ORDER BY updated_at DESC",
  );
  return rows.flatMap((r) => (typeof r.info?.sub === 'string'
    ? [{ sub: r.info.sub, email: typeof r.info.email === 'string' ? r.info.email : null, name: typeof r.info.name === 'string' ? r.info.name : null, updatedAt: r.updated_at }]
    : []));
}

/** Mã làm mới của một lần đăng nhập (null khi không có hoặc giải mã hỏng). */
export async function loginRefreshToken(sub: string): Promise<string | null> {
  const r = await one<{ token_enc: string }>("SELECT token_enc FROM channel_credentials WHERE kind='google' AND account_id=$1 AND meta_app_id IS NULL", [userAccountId(sub)]);
  return r ? safeDecrypt(r.token_enc) : null;
}

/** Gỡ một lần đăng nhập (không gỡ dòng của các gian đã thêm; gian vẫn chạy tới khi gỡ gian). */
export async function deleteGoogleLogin(sub: string): Promise<boolean> {
  return (await query("DELETE FROM channel_credentials WHERE kind='google' AND account_id=$1 AND meta_app_id IS NULL RETURNING 1", [userAccountId(sub)])).length > 0;
}

/** Chép mã của lần đăng nhập sang dòng của gian (khi thêm địa điểm thành gian). `client` = chạy trong transaction của bên gọi. false = lần đăng nhập không còn. */
export async function bindLocationLogin(externalId: string, sub: string, info: Record<string, unknown>, client?: pg.PoolClient): Promise<boolean> {
  const sql =
    `INSERT INTO channel_credentials (kind, account_id, token_enc, info, meta_app_id)
     SELECT 'google', $1, token_enc, jsonb_build_object('sub', $2::text, 'email', info->>'email') || $3::jsonb, NULL
     FROM channel_credentials WHERE kind='google' AND account_id=$4 AND meta_app_id IS NULL
     ON CONFLICT (kind, account_id, meta_app_id) DO UPDATE SET token_enc=EXCLUDED.token_enc, info=EXCLUDED.info, updated_at=now()
     RETURNING 1`;
  const params = [externalId, sub, JSON.stringify(info), userAccountId(sub)];
  const rows = client ? (await client.query(sql, params)).rows : await query(sql, params);
  return rows.length > 0;
}

export interface LocationLogin {
  refreshToken: string;
  sub: string | null;
  info: Record<string, unknown>;
}

/** Mã làm mới của gian theo external_id (null khi chưa có, hoặc giải mã hỏng). */
export async function locationLogin(externalId: string): Promise<LocationLogin | null> {
  const r = await one<{ token_enc: string; info: Record<string, unknown> | null }>(
    "SELECT token_enc, info FROM channel_credentials WHERE kind='google' AND account_id=$1 AND meta_app_id IS NULL", [externalId],
  );
  const token = r ? safeDecrypt(r.token_enc) : null;
  if (!r || !token) return null;
  return { refreshToken: token, sub: typeof r.info?.sub === 'string' ? r.info.sub : null, info: r.info ?? {} };
}

/** Thông tin đã lưu của gian (không có mã): link viết đánh giá, tên địa điểm, email tài khoản Google. */
export async function locationInfo(externalId: string): Promise<Record<string, unknown> | null> {
  const r = await one<{ info: Record<string, unknown> | null }>("SELECT info FROM channel_credentials WHERE kind='google' AND account_id=$1 AND meta_app_id IS NULL", [externalId]);
  return r ? r.info ?? {} : null;
}

/** Ghi thêm thông tin vào dòng của gian (vd link viết đánh giá vừa đọc lại từ Google). */
export async function updateLocationInfo(externalId: string, patch: Record<string, unknown>): Promise<void> {
  await query("UPDATE channel_credentials SET info = COALESCE(info, '{}'::jsonb) || $2::jsonb, updated_at=now() WHERE kind='google' AND account_id=$1 AND meta_app_id IS NULL", [externalId, JSON.stringify(patch)]);
}

/** Gỡ dòng mã của gian (khi gỡ gian Google). */
export async function deleteLocationLogin(externalId: string): Promise<void> {
  await query("DELETE FROM channel_credentials WHERE kind='google' AND account_id=$1 AND meta_app_id IS NULL", [externalId]);
}

function safeDecrypt(enc: string): string | null {
  try {
    return decrypt(enc);
  } catch {
    return null;
  }
}
