// OAuth client Google (Client ID, Client secret) do Quản trị nhập trên giao diện, lưu ở bảng settings; secret mã hoá bằng cùng khoá với token Meta.
// Thứ tự dùng: cấu hình trên giao diện trước, không có thì biến môi trường GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET.
// Mỗi lần cần đều đọc lại từ DB (một dòng theo khoá chính, chỉ khi đổi mã truy cập hay nối tài khoản): lưu hay xoá là máy chủ và worker
// dùng ngay, không cần khởi động lại. Không bao giờ trả secret ra API hay ghi log.
import { env } from '../../config.js';
import { one, query } from '../../db/index.js';
import { decrypt, encrypt } from '../../lib/crypto.js';

export const OAUTH_SETTING_KEY = 'google_oauth_client';
export const CLIENT_ID_RE = /^[0-9A-Za-z-]{6,150}\.apps\.googleusercontent\.com$/;
export const SECRET_MIN = 10;
export const SECRET_MAX = 200;

export interface GoogleClient {
  id: string;
  secret: string;
}

interface Stored {
  client_id: string;
  secret_enc: string;
  saved_at: string;
  saved_by: number | null;
}

export type GoogleClientSource = 'ui' | 'env';

async function stored(): Promise<Stored | null> {
  const r = await one<{ value: Partial<Stored> | null }>('SELECT value FROM settings WHERE key=$1', [OAUTH_SETTING_KEY]);
  const v = r?.value;
  return v && typeof v.client_id === 'string' && typeof v.secret_enc === 'string'
    ? { client_id: v.client_id, secret_enc: v.secret_enc, saved_at: String(v.saved_at ?? ''), saved_by: typeof v.saved_by === 'number' ? v.saved_by : null }
    : null;
}

function envClient(): GoogleClient | null {
  const { GOOGLE_OAUTH_CLIENT_ID: id, GOOGLE_OAUTH_CLIENT_SECRET: secret } = env();
  return id && secret ? { id, secret } : null;
}

/** OAuth client đang dùng và nguồn của nó; null khi chưa cấu hình ở đâu cả. Secret trên DB giải mã hỏng thì coi như chưa cấu hình trên giao diện. */
export async function resolveGoogleClient(): Promise<{ client: GoogleClient; source: GoogleClientSource } | null> {
  const s = await stored();
  if (s) {
    try {
      return { client: { id: s.client_id, secret: decrypt(s.secret_enc) }, source: 'ui' };
    } catch {
      // khoá giải mã đổi: rơi về .env
    }
  }
  const e = envClient();
  return e ? { client: e, source: 'env' } : null;
}

/** Client ID che bớt để hiện trên giao diện: 6 ký tự đầu … đuôi .apps.googleusercontent.com */
export function maskClientId(id: string): string {
  const m = /^(.*)(\.apps\.googleusercontent\.com)$/.exec(id);
  const head = m ? m[1]! : id;
  return `${head.slice(0, 6)}…${m ? m[2] : ''}`;
}

export interface OAuthConfigView {
  configured: boolean;
  source: GoogleClientSource | null;
  client_id: string | null;
  saved_at: string | null;
  saved_by: string | null;
  env_configured: boolean;
}

/** Thông tin cấu hình cho giao diện (không có secret). */
export async function oauthConfigView(): Promise<OAuthConfigView> {
  const s = await stored();
  const using = await resolveGoogleClient();
  const by = s?.saved_by ? await one<{ display_name: string | null; username: string }>('SELECT display_name, username FROM users WHERE id=$1', [s.saved_by]) : null;
  return {
    configured: using !== null,
    source: using?.source ?? null,
    client_id: using ? maskClientId(using.client.id) : null,
    saved_at: using?.source === 'ui' ? s?.saved_at ?? null : null,
    saved_by: using?.source === 'ui' && by ? by.display_name || by.username : null,
    env_configured: envClient() !== null,
  };
}

export async function saveOAuthConfig(clientId: string, secret: string, userId: number): Promise<void> {
  const value = { client_id: clientId, secret_enc: encrypt(secret), saved_at: new Date().toISOString(), saved_by: userId };
  await query(
    'INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()',
    [OAUTH_SETTING_KEY, JSON.stringify(value)],
  );
}

/** Xoá cấu hình trên giao diện (sau đó dùng .env nếu có). true = đã có để xoá. */
export async function deleteOAuthConfig(): Promise<boolean> {
  return (await query('DELETE FROM settings WHERE key=$1 RETURNING 1', [OAUTH_SETTING_KEY])).length > 0;
}
