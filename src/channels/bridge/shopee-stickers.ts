// Kho nhãn dán của Shopee (bản Việt Nam): đọc từ máy chủ tệp tĩnh công khai của Shopee.
// Danh sách bộ ở manifest.json; nhãn dán của một bộ ở packs/<mã bộ>/<mã bộ>.json; ảnh ở packs/<mã bộ>/<mã nhãn dán>@1x.<đuôi>.
// Trình duyệt nhân viên lấy ảnh thẳng từ máy chủ Shopee; botHub không lưu tệp nào. Đã đọc thử 07/12/2026.
import type { MetaSticker, MetaStickerPack } from '../meta/stickers.js';
import { StickerError } from '../meta/stickers.js';

const BASE = 'https://deo.shopeemobile.com/shopee/shopee-sticker-live-vn';
const PACK_RE = /^[a-z0-9_]{3,60}$/;
const SID_RE = /^[A-Za-z0-9_]{1,20}$/;
/** Mã gửi sang cầu nối Shopee: "<mã bộ>:<mã nhãn dán>" */
export const SHOPEE_STICKER_ID_RE = /^[a-z0-9_]{3,60}:[A-Za-z0-9_]{1,20}$/;

/** Ảnh nhãn dán Shopee: đúng máy chủ và thư mục kho nhãn dán. */
export function isShopeeStickerImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'deo.shopeemobile.com' && u.pathname.startsWith('/shopee/shopee-sticker-live-vn/packs/');
  } catch {
    return false;
  }
}

const TTL_MS = 6 * 3_600_000;
const cache = new Map<string, { at: number; data: unknown }>();
export const clearShopeeStickerCache = (): void => cache.clear();

export interface ShopeeStickerDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
}

async function getJson(path: string, deps: ShopeeStickerDeps): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const hit = cache.get(path);
  if (hit && now() - hit.at < TTL_MS) return hit.data as Record<string, unknown>;
  let res: Response;
  try {
    res = await (deps.fetchFn ?? fetch)(`${BASE}/${path}`, { signal: AbortSignal.timeout(12_000), redirect: 'error' });
  } catch {
    throw new StickerError('không kết nối được tới kho nhãn dán Shopee');
  }
  const body = res.ok ? ((await res.json().catch(() => null)) as unknown) : null;
  if (typeof body !== 'object' || body === null) throw new StickerError(`kho nhãn dán Shopee trả lỗi ${res.status}`);
  cache.set(path, { at: now(), data: body });
  return body as Record<string, unknown>;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

async function packStickers(packId: string, deps: ShopeeStickerDeps): Promise<MetaSticker[]> {
  const body = await getJson(`packs/${packId}/${packId}.json`, deps);
  const out: MetaSticker[] = [];
  for (const s of Array.isArray(body.stickers) ? body.stickers : []) {
    if (!isRec(s) || typeof s.sid !== 'string' || !SID_RE.test(s.sid)) continue;
    const ext = s.ext === 'gif' ? 'gif' : 'png';
    out.push({ id: `${packId}:${s.sid}`, name: '', image_url: `${BASE}/packs/${packId}/${s.sid}@1x.${ext}` });
  }
  return out;
}

/** Nhãn dán của một bộ: mã gửi qua cầu nối và ảnh xem trước. */
export function listShopeePackStickers(packId: string, deps: ShopeeStickerDeps = {}): Promise<MetaSticker[]> {
  return PACK_RE.test(packId) ? packStickers(packId, deps) : Promise.resolve([]);
}

/** Các bộ nhãn dán của Shopee Việt Nam; ảnh nhỏ của bộ là nhãn dán đầu tiên. Bộ không đọc được thì bỏ qua. */
export async function listShopeeStickerPacks(deps: ShopeeStickerDeps = {}): Promise<MetaStickerPack[]> {
  const manifest = await getJson('manifest.json', deps);
  const ids = (Array.isArray(manifest.packs) ? manifest.packs : []).map((p) => (isRec(p) && typeof p.pid === 'string' ? p.pid : '')).filter((id) => PACK_RE.test(id)).slice(0, 40);
  const packs = await Promise.all(ids.map(async (id): Promise<MetaStickerPack | null> => {
    const stickers = await packStickers(id, deps).catch(() => []);
    return stickers.length ? { id, name: id.replace(/_vn(_new)?$/, '').replaceAll('_', ' '), count: stickers.length, preview_url: stickers[0]!.image_url } : null;
  }));
  return packs.filter((p): p is MetaStickerPack => p !== null);
}
