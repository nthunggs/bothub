// Kết nối cửa hàng Shopify (trang Kết nối → Shopify, chỉ Quản trị; gắn dưới /data-connections/shopify nên dùng chung lớp kiểm vai trò).
// Hai cách xác thực: Client ID và Client secret của app tạo ở Dev Dashboard (app mới chỉ còn cách này), hoặc Admin API access token của app cũ.
// Khoá chỉ đi một chiều vào máy chủ (mã hoá khi lưu), không trả lại trình duyệt, không ghi vào nhật ký thao tác.
import { Hono } from 'hono';
import { z } from 'zod';
import { getSetting, one, query, setSetting } from '../../db/index.js';
import { encrypt } from '../../lib/crypto.js';
import { checkShopify, clearShopifyFactsCache, SHOPIFY_CLIENT_ID_RE, SHOPIFY_TOKEN_RE, ShopifyError, type ShopifyAuth } from '../../lib/shopify-facts.js';
import { listShopifyConnections, normalizeShopDomain, SHOPIFY_CONN_COLS, shopifyAuthKindOf, shopifyConnectionById, shopifyConnOf, type ShopifyConnectionRow } from '../../lib/shopify-connections.js';
import { productFactsSettingsOf } from '../../inbox/order-bot/facts-source.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam, parseBody } from '../util.js';

/** Thay được trong test để không gọi Shopify thật */
export const shopifyConnectionDeps: { fetchFn: typeof fetch } = { fetchFn: (...a) => fetch(...a) };

const DOMAIN_MSG = 'Tên miền cửa hàng không hợp lệ: nhập dạng <tên cửa hàng>.myshopify.com';
const KEY_MSG = 'Nhập Client ID cùng Client secret của app, hoặc Admin API access token của app tạo trong trang quản trị Shopify (chỉ một trong hai cách)';
const name = z.string().trim().min(1).max(80);
const key = z.string().trim().min(1).max(300);
const Keys = { token: key.optional(), client_id: key.optional(), client_secret: key.optional() };
const Create = z.object({ name, domain: z.string().trim().min(1).max(200), ...Keys }).strict();
const Patch = z.object({ name: name.optional(), ...Keys }).strict();

/** Khoá người dùng vừa nhập → cách xác thực; không nhập gì thì null; nhập lẫn hai cách, thiếu một nửa hoặc sai dạng thì báo lỗi 400. */
function authOf(b: { token?: string; client_id?: string; client_secret?: string }): ShopifyAuth | null {
  const client = b.client_id !== undefined || b.client_secret !== undefined;
  if (!client && b.token === undefined) return null;
  if (client && (b.token !== undefined || !b.client_id || !b.client_secret)) throw new HttpError(400, KEY_MSG);
  if (client) {
    // Lỗi hay gặp: dán Client ID vào cả hai ô (Shopify che Client secret, phải bấm hiện rồi mới chép được)
    if (b.client_id === b.client_secret) throw new HttpError(400, 'Ô Client secret đang trùng với Client ID. Ở mục Settings của app trên Dev Dashboard, bấm biểu tượng con mắt cạnh ô Secret để hiện, rồi chép giá trị đó (thường bắt đầu bằng shpss_)');
    if (!SHOPIFY_CLIENT_ID_RE.test(b.client_id!) || !SHOPIFY_TOKEN_RE.test(b.client_secret!)) throw new HttpError(400, 'Client ID hoặc Client secret không đúng dạng: chép lại từ mục Settings của app trên Dev Dashboard');
    return { kind: 'client', clientId: b.client_id!, clientSecret: b.client_secret! };
  }
  if (!SHOPIFY_TOKEN_RE.test(b.token!)) throw new HttpError(400, 'Token không đúng dạng: dán Admin API access token của app (bắt đầu bằng shpat_)');
  return { kind: 'token', token: b.token! };
}

const CHECK_NOTE: Record<ShopifyError['kind'], string> = {
  bad_config: 'Khoá đã lưu không đọc được: sửa kết nối và nhập lại khoá',
  auth: 'Shopify từ chối khoá: kiểm lại Client ID, Client secret (hoặc token), app đã cài lên cửa hàng chưa và có quyền read_products chưa',
  secret: 'Shopify báo Client secret sai: ở mục Settings của app trên Dev Dashboard, bấm hiện ô Secret rồi chép lại (thường bắt đầu bằng shpss_, khác với Client ID), bấm Sửa và nhập lại cả hai ô',
  org: 'Shopify không cho app này lấy token của cửa hàng: app và cửa hàng phải thuộc cùng một tổ chức trên Dev Dashboard',
  network: 'Không gọi được Shopify: kiểm lại tên miền, hoặc thử lại sau ít phút',
  invalid: 'Shopify không nhận lệnh đọc: kiểm lại tên miền cửa hàng và quyền read_products của app',
};

/** Bản cho giao diện: không có khoá dưới bất kỳ dạng nào, chỉ cho biết đang xác thực theo cách nào. */
export async function publicShopifyConnections(): Promise<{ id: number; name: string; domain: string; auth_kind: ShopifyAuth['kind'] | null; facts_source: boolean; last_check_at: string | null; last_check_ok: boolean | null; last_check_note: string | null }[]> {
  const chosen = productFactsSettingsOf(await getSetting<unknown>('product_facts', null)).shopify_connection_id;
  return (await listShopifyConnections()).map((r) => ({ id: r.id, name: r.name, domain: r.domain, auth_kind: shopifyAuthKindOf(r), facts_source: r.id === chosen, last_check_at: r.last_check_at, last_check_ok: r.last_check_ok, last_check_note: r.last_check_note }));
}

async function check(row: ShopifyConnectionRow): Promise<{ ok: boolean; note: string }> {
  let ok = false;
  let note: string;
  try {
    const conn = shopifyConnOf(row);
    if (!conn) throw new ShopifyError('bad_config');
    const shop = await checkShopify(conn, shopifyConnectionDeps.fetchFn);
    ok = true;
    note = `Kết nối được: ${shop.name || row.domain}${shop.products === null ? '' : `, ${shop.products} sản phẩm`}`.slice(0, 200);
  } catch (e) {
    note = e instanceof ShopifyError ? CHECK_NOTE[e.kind] : 'Không gọi được Shopify';
  }
  await query('UPDATE shopify_connections SET last_check_at=now(), last_check_ok=$2, last_check_note=$3 WHERE id=$1', [row.id, ok, note]);
  return { ok, note };
}

const view = async (extra: Record<string, unknown> = {}) => ({ shopify: await publicShopifyConnections(), ...extra });

export const shopifyConnectionRoutes = new Hono<AppEnv>();

shopifyConnectionRoutes.post('/', async (c) => {
  const b = await parseBody(c, Create);
  const domain = normalizeShopDomain(b.domain);
  if (!domain) throw new HttpError(400, DOMAIN_MSG);
  const auth = authOf(b);
  if (!auth) throw new HttpError(400, KEY_MSG);
  if (await one('SELECT 1 FROM shopify_connections WHERE domain=$1', [domain])) throw new HttpError(409, 'Cửa hàng này đã có kết nối, hãy sửa kết nối đang có');
  const row = await one<ShopifyConnectionRow>(`INSERT INTO shopify_connections (name, domain, config_enc) VALUES ($1,$2,$3) RETURNING ${SHOPIFY_CONN_COLS}`, [b.name, domain, encrypt(JSON.stringify(auth))]);
  await audit(c.get('user').id, 'SHOPIFY_CONNECTION_CREATE', 'shopify_connection', row!.id, undefined, { name: b.name, domain, auth_kind: auth.kind });
  return c.json(await view({ check: await check(row!) }));
});

shopifyConnectionRoutes.patch('/:id', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, Patch);
  const old = await shopifyConnectionById(id);
  if (!old) throw new HttpError(404, 'Không thấy kết nối');
  const auth = authOf(b);
  await query('UPDATE shopify_connections SET name=$2, config_enc=$3, updated_at=now() WHERE id=$1', [id, b.name ?? old.name, auth ? encrypt(JSON.stringify(auth)) : old.config_enc]);
  await audit(c.get('user').id, 'SHOPIFY_CONNECTION_UPDATE', 'shopify_connection', id, { name: old.name }, { name: b.name ?? old.name, key_changed: !!auth, ...(auth ? { auth_kind: auth.kind } : {}) });
  if (!auth) return c.json(await view({ check: null }));
  // Khoá mới: bỏ token và kết quả lỗi đang nhớ của khoá cũ rồi kiểm ngay
  clearShopifyFactsCache();
  return c.json(await view({ check: await check((await shopifyConnectionById(id))!) }));
});

shopifyConnectionRoutes.post('/:id/check', async (c) => {
  const row = await shopifyConnectionById(idParam(c));
  if (!row) throw new HttpError(404, 'Không thấy kết nối');
  return c.json(await view({ check: await check(row) }));
});

shopifyConnectionRoutes.delete('/:id', async (c) => {
  const id = idParam(c);
  const row = await shopifyConnectionById(id);
  if (!row) throw new HttpError(404, 'Không thấy kết nối');
  await query('DELETE FROM shopify_connections WHERE id=$1', [id]);
  // Kết nối đang là nguồn tư vấn thì bỏ chọn, để cài đặt không trỏ vào kết nối đã xoá
  const pf = productFactsSettingsOf(await getSetting<unknown>('product_facts', null));
  if (pf.shopify_connection_id === id) await setSetting('product_facts', { ...pf, shopify_connection_id: null });
  clearShopifyFactsCache();
  await audit(c.get('user').id, 'SHOPIFY_CONNECTION_DELETE', 'shopify_connection', id, { name: row.name, domain: row.domain });
  return c.json(await view());
});
