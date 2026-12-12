// Kho nhãn dán của Zalo cho Zalo OA: đọc từ trang kho nhãn dán công khai của Zalo (stickers.zaloapp.com).
// Danh sách bộ ở /sticker; nhãn dán của một bộ kèm mã gửi qua OA API ở /cate-stickers?cid=<mã bộ> (trang /oa/detail gọi lệnh này). Đều là JSON.
// Ảnh nằm ở máy chủ Zalo (zalo-api.zadn.vn), trình duyệt nhân viên lấy thẳng; botHub không lưu tệp nào. Đã đọc thử 07/12/2026.
import type { MetaSticker, MetaStickerPack } from '../meta/stickers.js';
import { StickerError } from '../meta/stickers.js';

const STORE = 'https://stickers.zaloapp.com';
export const ZALO_STICKER_ID_RE = /^[a-f0-9]{12,40}$/;

/** Ảnh nhãn dán, ảnh bộ nhãn dán của Zalo: chỉ nhận địa chỉ https trên zadn.vn. */
export function isZaloStickerImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname.toLowerCase().endsWith('.zadn.vn');
  } catch {
    return false;
  }
}

// Kho của Zalo ít đổi: đệm 6 giờ
const TTL_MS = 6 * 3_600_000;
const CACHE_MAX = 300;
const cache = new Map<string, { at: number; data: unknown }>();
export const clearZaloStickerCache = (): void => cache.clear();

export interface ZaloStickerDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
}

async function cached<T>(key: string, deps: ZaloStickerDeps, load: (fetchFn: typeof fetch) => Promise<T>): Promise<T> {
  const now = deps.now ?? Date.now;
  const hit = cache.get(key);
  if (hit && now() - hit.at < TTL_MS) return hit.data as T;
  const data = await load(deps.fetchFn ?? fetch);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: now(), data });
  return data;
}

async function get(path: string, fetchFn: typeof fetch): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(new URL(path, STORE), { signal: AbortSignal.timeout(12_000), redirect: 'error', headers: { Accept: 'application/json, text/html' } });
  } catch {
    throw new StickerError('không kết nối được tới kho nhãn dán Zalo');
  }
  if (!res.ok) throw new StickerError(`kho nhãn dán Zalo trả lỗi ${res.status}`);
  return res;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Các bộ nhãn dán (tên, số nhãn dán, ảnh nhỏ), bỏ bộ trùng. */
export function listZaloStickerPacks(deps: ZaloStickerDeps = {}): Promise<MetaStickerPack[]> {
  return cached('packs', deps, async (fetchFn) => {
    const body = (await (await get('/sticker', fetchFn)).json().catch(() => null)) as { value?: unknown } | null;
    const value = isRec(body?.value) ? body.value : null;
    if (!value) throw new StickerError('kho nhãn dán Zalo trả dữ liệu lạ');
    const out: MetaStickerPack[] = [];
    const seen = new Set<string>();
    // Bộ nổi bật trước, rồi tới toàn bộ
    for (const group of ['hot', 'all']) {
      for (const r of Array.isArray(value[group]) ? (value[group] as unknown[]) : []) {
        if (!isRec(r)) continue;
        const id = str(r.id, 40);
        const preview = [str(r.iconUrl, 1000), str(r.thumbImg, 1000)].find(isZaloStickerImageUrl);
        if (!ZALO_STICKER_ID_RE.test(id) || seen.has(id) || !preview) continue;
        seen.add(id);
        out.push({ id, name: str(r.name, 120), count: Math.max(0, parseInt(str(r.totalImage, 20), 10) || 0), preview_url: preview });
      }
    }
    return out;
  });
}

/** Nhãn dán của một bộ: mã gửi qua OA API và ảnh xem trước. */
export function listZaloPackStickers(packId: string, deps: ZaloStickerDeps = {}): Promise<MetaSticker[]> {
  if (!ZALO_STICKER_ID_RE.test(packId)) return Promise.resolve([]);
  return cached(`pack:${packId}`, deps, async (fetchFn) => {
    const body = (await (await get(`/cate-stickers?cid=${packId}`, fetchFn)).json().catch(() => null)) as { value?: unknown } | null;
    if (!Array.isArray(body?.value)) throw new StickerError('kho nhãn dán Zalo trả dữ liệu lạ');
    const out: MetaSticker[] = [];
    for (const r of body.value) {
      if (!isRec(r)) continue;
      const id = str(r.id, 40);
      const image = str(r.url, 1000);
      if (ZALO_STICKER_ID_RE.test(id) && isZaloStickerImageUrl(image)) out.push({ id, name: '', image_url: image });
    }
    return out;
  });
}

const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();

/** Kho Zalo không có tìm theo từ khoá: lọc các bộ theo tên (không phân biệt dấu). */
export async function searchZaloStickerPacks(q: string, deps: ZaloStickerDeps = {}): Promise<MetaStickerPack[]> {
  const term = plain(q.trim());
  const packs = await listZaloStickerPacks(deps);
  return term ? packs.filter((p) => plain(p.name).includes(term)) : packs;
}
