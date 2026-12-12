// Các mục của mô tả sản phẩm (thành phần, cách dùng, tóm tắt, công dụng, lưu ý…) lấy từ một cửa hàng Shopify, tra theo SKU của phân loại (Admin GraphQL).
// Dùng khi cửa hàng viết mô tả đầy đủ ở Shopify còn hộp thư bán ở kênh khác: sản phẩm khớp nhau bằng SKU.
// Chỉ đọc chữ của mô tả; không tải, không lưu ảnh nào. Kết quả đệm trong bộ nhớ theo SKU, không đồng bộ cả danh mục.
import { productSectionsOf, type ProductSections } from './product-sections.js';
import { faqOf, foldName, infoFactsOf, labelTablesOf, labelTextFor, originOf, type LabelTable } from './shopify-metafields.js';

/** Phiên bản Admin API của Shopify (đổi ở đây khi Shopify ngừng phiên bản này) */
export const SHOPIFY_API_VERSION = '2026-04';
export const SHOPIFY_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
/** Token Admin API của Shopify: chữ, số, gạch dưới (vd "shpat_…"); chặn ký tự lạ lọt vào header */
export const SHOPIFY_TOKEN_RE = /^[A-Za-z0-9_]{20,200}$/;
/** SKU đưa vào câu tìm: chữ, số và vài dấu thường gặp; SKU khác dạng thì bỏ qua nguồn này */
const SKU_RE = /^[A-Za-z0-9._\-/]{1,60}$/;
export const SHOPIFY_TIMEOUT_MS = 5_000;
export const SHOPIFY_CACHE_TTL_MS = 3 * 60 * 60_000;
/** Lỗi mạng, hết giờ chờ: nhớ ngắn để một cửa hàng đang lỗi không làm mọi lượt chờ đủ 5 giây */
export const SHOPIFY_ERROR_TTL_MS = 60_000;
const CACHE_MAX = 3000;

export interface ShopifyConfig { domain: string; token: string }

/**
 * Hai cách xác thực với Shopify:
 * - `client`: app tạo ở Dev Dashboard (cách duy nhất cho app mới). botHub đổi Client ID và Client secret lấy token sống 24 giờ, tự xin lại khi hết hạn.
 * - `token`: Admin API access token không hết hạn của app cũ tạo trong trang quản trị Shopify (Shopify không cho tạo mới loại này nữa).
 */
export type ShopifyAuth = { kind: 'token'; token: string } | { kind: 'client'; clientId: string; clientSecret: string };
export interface ShopifyConn { domain: string; auth: ShopifyAuth }
export const SHOPIFY_CLIENT_ID_RE = /^[A-Za-z0-9_-]{16,80}$/;
/** Token 24 giờ được xin lại trước khi hết hạn chừng này */
const TOKEN_REFRESH_EARLY_MS = 5 * 60_000;

export interface ShopFacts {
  /** Tên sản phẩm ở cửa hàng nguồn */
  title: string;
  /** Hãng và loại sản phẩm ghi ở cửa hàng nguồn; trống thì chuỗi rỗng */
  vendor: string;
  /** Tag dạng "Khoá: giá trị" của sản phẩm (vd "Dạng: Bột"), đã bỏ nhãn kỹ thuật */
  attributes: string[];
  type: string;
  /** Các mục của mô tả, chia theo tiêu đề */
  sections: ProductSections;
  /** Tên các phân loại của sản phẩm khi có từ 2 trở lên (mô tả dùng chung cho mọi phân loại) */
  variants: string[];
  /** Phân loại có SKU đúng bằng SKU hỏi */
  variant: ShopVariant;
  /** Mọi phân loại của sản phẩm (tối đa 50), để chọn bảng nhãn theo tên vị khách hỏi */
  variantList: ShopVariant[];
  /** Bảng trên nhãn cửa hàng lưu riêng theo phân loại */
  labels: LabelTable[];
  /** Bảng thành phần dự phòng (một bảng, tên bảng thường ghi vị); chỉ dùng khi không có `labels` */
  infoFacts: { title: string; text: string } | null;
  /** Nước xuất xứ cửa hàng ghi */
  origin: string | null;
}

export interface ShopVariant {
  /** Mã số của ProductVariant (phần cuối của gid) */
  id: string;
  title: string;
}

/**
 * Bảng trên nhãn của đúng một phân loại; null = cửa hàng chưa lưu bảng riêng cho phân loại đó (khi ấy dùng bảng trong mô tả, là bảng của MỘT phân loại không rõ).
 * Bảng không ghi thuộc phân loại nào chỉ dùng cho sản phẩm một phân loại. Bảng dự phòng chỉ dùng khi tên bảng nêu đúng vị, hoặc sản phẩm một phân loại.
 */
export function labelOfVariant(shop: Pick<ShopFacts, 'labels' | 'infoFacts' | 'variantList'>, v: ShopVariant): string | null {
  const own = shop.labels.find((l) => l.variantIds.includes(v.id));
  if (own) return labelTextFor(own, v.id);
  const single = shop.variantList.length <= 1;
  if (single) {
    const loose = shop.labels.find((l) => l.variantIds.length === 0);
    if (loose) return loose.text;
  }
  if (shop.labels.length || !shop.infoFacts) return null;
  if (single) return shop.infoFacts.text;
  // Tên phân loại dạng "Chocolate / 5 Lbs": phần không có số là tên vị; bảng phải nêu đúng tên vị đó
  const title = ` ${foldName(shop.infoFacts.title)} `;
  const flavors = v.title.split('/').map(foldName).filter((o) => o.length >= 3 && !/\d/.test(o));
  return flavors.length > 0 && flavors.every((f) => title.includes(` ${f} `)) ? shop.infoFacts.text : null;
}

export interface ShopFactsSource {
  /** null = SKU không có ở cửa hàng nguồn, SKU không hợp lệ, hoặc cửa hàng không trả lời kịp */
  bySku(sku: string): Promise<ShopFacts | null>;
}

const QUERY = `query FactsBySku($q: String!) {
  productVariants(first: 5, query: $q) {
    nodes {
      id sku title
      product {
        title vendor productType tags descriptionHtml
        variants(first: 50) { nodes { id title } }
        supplementFacts: metafield(namespace: "specs", key: "supplement_facts") { value }
        infoFacts: metafield(namespace: "info", key: "facts") { value }
        faq: metafield(namespace: "info", key: "faq") { value }
        origin: metafield(namespace: "legal", key: "origin") { value }
      }
    }
  }
}`;

const CHECK_QUERY = '{ shop { name } productsCount { count } }';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const ATTRIBUTES_MAX = 12;
/**
 * Tag của sản phẩm thường lẫn dữ kiện ("Dạng: Bột", "Nhóm: Whey protein") với nhãn kỹ thuật của khâu nhập liệu ("pancake-import").
 * Chỉ giữ tag dạng "Khoá: giá trị" có khoá bắt đầu bằng chữ hoa; bỏ tag không có dấu hai chấm, tag bắt đầu bằng chữ thường hay số, tag nêu giá.
 */
export function attributeTags(tags: unknown[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const t = str(raw).replace(/\s+/g, ' ').trim();
    const m = /^(\p{Lu}[^:]{0,40}):\s*(\S.{0,80})$/u.exec(t);
    if (!m || /giá|price/i.test(m[1]!)) continue;
    const tag = `${m[1]!.trim()}: ${m[2]!.trim()}`;
    if (!out.some((o) => o.toLowerCase() === tag.toLowerCase())) out.push(tag);
    if (out.length >= ATTRIBUTES_MAX) break;
  }
  return out;
}

export class ShopifyError extends Error {
  constructor(public kind: 'bad_config' | 'auth' | 'secret' | 'org' | 'network' | 'invalid') {
    super(kind);
    this.name = 'ShopifyError';
  }
}

async function gql(cfg: ShopifyConfig, query: string, variables: Json, fetchFn: typeof fetch): Promise<Json> {
  if (!SHOPIFY_DOMAIN_RE.test(cfg.domain) || !SHOPIFY_TOKEN_RE.test(cfg.token)) throw new ShopifyError('bad_config');
  let res: Response;
  try {
    res = await fetchFn(`https://${cfg.domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-shopify-access-token': cfg.token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(SHOPIFY_TIMEOUT_MS),
      redirect: 'error',
    });
  } catch {
    throw new ShopifyError('network');
  }
  if (res.status === 401 || res.status === 403) throw new ShopifyError('auth');
  if (!res.ok) throw new ShopifyError(res.status >= 500 || res.status === 429 ? 'network' : 'invalid');
  const body = obj(await res.json().catch(() => null));
  if (arr(body.errors).length) throw new ShopifyError(/access|scope|denied/i.test(JSON.stringify(body.errors).slice(0, 500)) ? 'auth' : 'invalid');
  return obj(body.data);
}

const validAuth = (a: ShopifyAuth): boolean => (a.kind === 'token' ? SHOPIFY_TOKEN_RE.test(a.token) : SHOPIFY_CLIENT_ID_RE.test(a.clientId) && SHOPIFY_TOKEN_RE.test(a.clientSecret));
export const validShopifyConn = (c: ShopifyConn): boolean => SHOPIFY_DOMAIN_RE.test(c.domain) && validAuth(c.auth);

/** Token 24 giờ đã xin, theo cửa hàng và app; chỉ nằm trong bộ nhớ */
const tokens = new Map<string, { token: string; until: number }>();

/** Đổi Client ID và Client secret lấy token (client credentials grant). Chỉ dùng được khi app và cửa hàng cùng một tổ chức Shopify. */
async function exchangeToken(conn: ShopifyConn & { auth: { kind: 'client' } }, fetchFn: typeof fetch, now: () => number): Promise<string> {
  const key = `${conn.domain}|${conn.auth.clientId}`;
  const hit = tokens.get(key);
  if (hit && now() < hit.until) return hit.token;
  let res: Response;
  try {
    res = await fetchFn(`https://${conn.domain}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: conn.auth.clientId, client_secret: conn.auth.clientSecret }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(SHOPIFY_TIMEOUT_MS),
    });
  } catch {
    throw new ShopifyError('network');
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    if (/shop_not_permitted/i.test(text.slice(0, 500))) throw new ShopifyError('org');
    // Shopify trả invalid_request kèm "Missing or invalid client secret" khi secret sai (đo 09/12/2026)
    if (/invalid client secret/i.test(text.slice(0, 500))) throw new ShopifyError('secret');
    throw new ShopifyError(res.status >= 500 || res.status === 429 ? 'network' : res.status === 404 ? 'invalid' : 'auth');
  }
  let body: Json = {};
  try {
    body = obj(JSON.parse(text));
  } catch {
    // trả về không phải JSON: coi như không đọc được
  }
  const token = str(body.access_token);
  if (!SHOPIFY_TOKEN_RE.test(token)) throw new ShopifyError('invalid');
  const ttl = Number(body.expires_in) > 0 ? Number(body.expires_in) * 1000 : 60 * 60_000;
  tokens.set(key, { token, until: now() + Math.max(60_000, ttl - TOKEN_REFRESH_EARLY_MS) });
  return token;
}

/** Tên miền và token dùng được ngay của một kết nối. Token bị từ chối thì gọi `dropToken` để lượt sau xin lại. */
async function configOf(conn: ShopifyConn, fetchFn: typeof fetch, now: () => number): Promise<ShopifyConfig> {
  if (!validShopifyConn(conn)) throw new ShopifyError('bad_config');
  return { domain: conn.domain, token: conn.auth.kind === 'token' ? conn.auth.token : await exchangeToken(conn as ShopifyConn & { auth: { kind: 'client' } }, fetchFn, now) };
}
const dropToken = (conn: ShopifyConn): void => {
  if (conn.auth.kind === 'client') tokens.delete(`${conn.domain}|${conn.auth.clientId}`);
};

/** Một lệnh đọc với kết nối: token 24 giờ vừa bị thu hồi thì xin lại và thử thêm đúng một lần. */
async function gqlConn(conn: ShopifyConn, query: string, variables: Json, fetchFn: typeof fetch, now: () => number): Promise<Json> {
  try {
    return await gql(await configOf(conn, fetchFn, now), query, variables, fetchFn);
  } catch (e) {
    if (!(e instanceof ShopifyError) || e.kind !== 'auth' || conn.auth.kind !== 'client' || !tokens.has(`${conn.domain}|${conn.auth.clientId}`)) throw e;
    dropToken(conn);
    return gql(await configOf(conn, fetchFn, now), query, variables, fetchFn);
  }
}

/** Kiểm kết nối: tên cửa hàng và số sản phẩm. Ném ShopifyError khi tên miền, khoá sai hoặc không gọi được. */
export async function checkShopify(conn: ShopifyConn, fetchFn: typeof fetch = fetch, now: () => number = Date.now): Promise<{ name: string; products: number | null }> {
  const data = await gqlConn(conn, CHECK_QUERY, {}, fetchFn, now);
  const count = Number(obj(data.productsCount).count);
  return { name: str(obj(data.shop).name).slice(0, 120), products: Number.isFinite(count) ? count : null };
}

type Entry = { at: number; ttl: number; value: ShopFacts | null };
const cache = new Map<string, Entry>();
export function clearShopifyFactsCache(): void {
  cache.clear();
  tokens.clear();
}

/** Nguồn tra theo SKU của một cửa hàng Shopify, có đệm (kể cả kết quả "không có"). */
export function shopifyFactsSource(conn: ShopifyConn, fetchFn: typeof fetch = fetch, now: () => number = Date.now): ShopFactsSource {
  return {
    async bySku(raw) {
      const sku = raw.trim();
      if (!SKU_RE.test(sku)) return null;
      const key = `${conn.domain}|${sku.toLowerCase()}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < hit.ttl) return hit.value;
      let value: ShopFacts | null = null;
      let ttl = SHOPIFY_CACHE_TTL_MS;
      try {
        const data = await gqlConn(conn, QUERY, { q: `sku:"${sku}"` }, fetchFn, now);
        // Shopify tìm theo từ khoá nên có thể trả cả SKU gần giống, và bản khớp đúng không chắc đứng đầu: lấy vài kết quả rồi chọn đúng SKU hỏi
        const node = obj(arr(obj(data.productVariants).nodes).find((n) => str(obj(n).sku).trim().toLowerCase() === sku.toLowerCase()));
        const product = obj(node.product);
        // Shopify tìm theo từ khoá: chỉ nhận khi SKU trả về đúng là SKU hỏi
        if (str(node.sku).trim().toLowerCase() === sku.toLowerCase() && str(product.title)) {
          const variantOf = (n: Json): ShopVariant => ({ id: str(n.id).split('/').pop() ?? '', title: str(n.title).trim().slice(0, 120) });
          const variantList = arr(obj(product.variants).nodes).map((v) => variantOf(obj(v))).filter((v) => v.id);
          const names = variantList.map((v) => v.title).filter((n) => n && n !== 'Default Title');
          const meta = (k: string): unknown => obj(product[k]).value;
          value = {
            title: str(product.title).slice(0, 200), vendor: str(product.vendor).slice(0, 80), type: str(product.productType).slice(0, 80),
            attributes: attributeTags(arr(product.tags)),
            sections: productSectionsOf(str(product.descriptionHtml), { hoi_dap: faqOf(meta('faq')) }), variants: names.length >= 2 ? [...new Set(names)] : [],
            variant: variantOf(node), variantList, labels: labelTablesOf(meta('supplementFacts')), infoFacts: infoFactsOf(meta('infoFacts')), origin: originOf(meta('origin')),
          };
        }
      } catch {
        // Cửa hàng không trả lời kịp hoặc từ chối: coi như không có, lượt này dùng nguồn kế tiếp
        ttl = SHOPIFY_ERROR_TTL_MS;
      }
      cache.delete(key);
      cache.set(key, { at: now(), ttl, value });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
      return value;
    },
  };
}
