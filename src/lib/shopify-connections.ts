// Kết nối cửa hàng Shopify điền ở trang Kết nối → Shopify (bảng shopify_connections). Khoá (Client ID và Client secret của app Dev Dashboard,
// hoặc Admin API access token của app cũ) lưu mã hoá, chỉ giải mã ở máy chủ khi gọi Shopify; không trả về trình duyệt, không ghi vào nhật ký. Cửa hàng nào làm nguồn tư vấn thì chọn ở Cài đặt bot (settings.product_facts.shopify_connection_id).
import { one, query } from '../db/index.js';
import { decrypt } from './crypto.js';
import { SHOPIFY_DOMAIN_RE, shopifyFactsSource, validShopifyConn, type ShopFactsSource, type ShopifyAuth, type ShopifyConn } from './shopify-facts.js';

export interface ShopifyConnectionRow {
  id: number;
  name: string;
  domain: string;
  config_enc: string;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_note: string | null;
}

export const SHOPIFY_CONN_COLS = 'id::int AS id, name, domain, config_enc, last_check_at, last_check_ok, last_check_note';

/** "https://Ten-Cua-Hang.myshopify.com/admin" → "ten-cua-hang.myshopify.com"; chỉ gõ tên cửa hàng cũng được. Sai dạng thì null. */
export function normalizeShopDomain(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  const domain = host && !host.includes('.') ? `${host}.myshopify.com` : host;
  return SHOPIFY_DOMAIN_RE.test(domain) ? domain : null;
}

export const listShopifyConnections = (): Promise<ShopifyConnectionRow[]> => query<ShopifyConnectionRow>(`SELECT ${SHOPIFY_CONN_COLS} FROM shopify_connections ORDER BY id`);

export const shopifyConnectionById = (id: number): Promise<ShopifyConnectionRow | null> => one<ShopifyConnectionRow>(`SELECT ${SHOPIFY_CONN_COLS} FROM shopify_connections WHERE id=$1`, [id]);

/** Cách xác thực đã lưu của một kết nối (không kèm khoá): 'client' = app Dev Dashboard, 'token' = app cũ; cấu hình hỏng thì null. */
export const shopifyAuthKindOf = (row: Pick<ShopifyConnectionRow, 'domain' | 'config_enc'>): ShopifyAuth['kind'] | null => shopifyConnOf(row)?.auth.kind ?? null;

/** Tên miền và khoá đã giải mã của một kết nối; cấu hình hỏng hoặc sai dạng thì null. */
export function shopifyConnOf(row: Pick<ShopifyConnectionRow, 'domain' | 'config_enc'>): ShopifyConn | null {
  try {
    const raw = JSON.parse(decrypt(row.config_enc)) as Record<string, unknown>;
    const s = (v: unknown): string => (typeof v === 'string' ? v : '');
    const auth: ShopifyAuth = raw.kind === 'client' ? { kind: 'client', clientId: s(raw.clientId), clientSecret: s(raw.clientSecret) } : { kind: 'token', token: s(raw.token) };
    const conn = { domain: row.domain, auth };
    return validShopifyConn(conn) ? conn : null;
  } catch {
    return null;
  }
}

/** Nguồn tra theo SKU của một kết nối; kết nối không còn hoặc khoá hỏng thì null. */
export async function shopifyFactsSourceOfConnectionId(id: number, fetchFn: typeof fetch = fetch): Promise<ShopFactsSource | null> {
  const row = await shopifyConnectionById(id);
  const conn = row ? shopifyConnOf(row) : null;
  return conn ? shopifyFactsSource(conn, fetchFn) : null;
}
