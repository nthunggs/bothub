// Kết nối Sapo API điền trong Cài đặt (bảng sapo_connections). Bot có nguồn giá Sapo vẫn giữ bản cấu hình riêng trong bots.price_config_enc:
// cửa hàng nào bot đang dùng mà chưa có kết nối thì được chép sang một lần; sửa khoá ở kết nối thì ghi theo vào các bot cùng cửa hàng.
import { query } from '../../db/index.js';
import { decrypt, encrypt } from '../crypto.js';
import { normalizeSapoStore, type SapoConfig } from '../price-sources/sapo-source.js';
import { createSapoClient, type SapoClient } from './client.js';

export interface SapoConnectionRow {
  id: number;
  name: string;
  store: string;
  config_enc: string;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_note: string | null;
}

const COLS = 'id::int AS id, name, store, config_enc, last_check_at, last_check_ok, last_check_note';

function storeOf(enc: string): { store: string; cfg: SapoConfig } | null {
  try {
    const cfg = JSON.parse(decrypt(enc)) as SapoConfig;
    const store = normalizeSapoStore(cfg.store);
    return store && cfg.apiKey && cfg.apiPassword ? { store, cfg: { ...cfg, store } } : null;
  } catch {
    return null;
  }
}

/** Bot đang dùng cửa hàng Sapo nào mà chưa có kết nối thì tạo kết nối từ cấu hình của bot (tên kết nối = tên cửa hàng). Chạy lại không tạo trùng. */
export async function ensureSapoConnections(): Promise<void> {
  const bots = await query<{ price_config_enc: string }>("SELECT price_config_enc FROM bots WHERE price_source='sapo' AND price_config_enc IS NOT NULL ORDER BY id");
  for (const b of bots) {
    const s = storeOf(b.price_config_enc);
    if (!s) continue;
    await query('INSERT INTO sapo_connections (name, store, config_enc) VALUES ($1,$1,$2) ON CONFLICT (store) DO NOTHING', [s.store, encrypt(JSON.stringify(s.cfg))]);
  }
}

export async function listSapoConnections(): Promise<SapoConnectionRow[]> {
  await ensureSapoConnections();
  return query<SapoConnectionRow>(`SELECT ${COLS} FROM sapo_connections ORDER BY id`);
}

export const sapoClientOfConnection = (row: Pick<SapoConnectionRow, 'config_enc'>, fetchFn: typeof fetch = fetch): SapoClient =>
  createSapoClient(() => JSON.parse(decrypt(row.config_enc)) as SapoConfig, fetchFn);

/** Client của một kết nối theo mã; kết nối không còn thì null. */
export async function sapoClientOfConnectionId(id: number, fetchFn: typeof fetch = fetch): Promise<SapoClient | null> {
  const rows = await query<Pick<SapoConnectionRow, 'config_enc'>>('SELECT config_enc FROM sapo_connections WHERE id=$1', [id]);
  return rows[0] ? sapoClientOfConnection(rows[0], fetchFn) : null;
}

/** Số bot đang dùng cửa hàng này làm nguồn giá */
export async function botsUsingStore(store: string): Promise<number[]> {
  const bots = await query<{ id: number; price_config_enc: string }>("SELECT id::int AS id, price_config_enc FROM bots WHERE price_source='sapo' AND price_config_enc IS NOT NULL");
  return bots.filter((b) => storeOf(b.price_config_enc)?.store === store).map((b) => b.id);
}

/** Ghi khoá mới của kết nối vào các bot cùng cửa hàng, để bot, tạo đơn và đồng bộ đơn dùng ngay khoá mới. Trả số bot đã ghi. */
export async function pushConfigToBots(store: string, configEnc: string): Promise<number> {
  const ids = await botsUsingStore(store);
  if (ids.length) await query('UPDATE bots SET price_config_enc=$2, updated_at=now() WHERE id = ANY($1::bigint[])', [ids, configEnc]);
  return ids.length;
}
