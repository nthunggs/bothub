// Kho nhãn dán của Messenger (Graph API, app access token): tìm theo từ khoá, danh sách bộ, nhãn dán của một bộ.
// Chỉ nhãn dán miễn phí chính thức của Meta; gửi cho khách bằng mã nhãn dán (xem metaReply). Đã thử trên app thật 07/12/2026.
import { integ } from '../../lib/integration-config.js';

export interface MetaSticker {
  id: string;
  name: string;
  image_url: string;
}
export interface MetaStickerPack {
  id: string;
  name: string;
  count: number;
  preview_url: string;
}

export const STICKER_ID_RE = /^\d{5,20}$/;
/** Ảnh nhãn dán nằm ở máy chủ ảnh của Facebook: chỉ nhận địa chỉ https trên fbcdn.net (lưu vào tin đã gửi để khung chat hiện lại hình). */
export function isStickerImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname.toLowerCase().endsWith('.fbcdn.net');
  } catch {
    return false;
  }
}

// Địa chỉ ảnh của Meta có hạn dùng: đệm ngắn, đủ cho một lượt nhân viên mở hộp chọn nhiều lần
const TTL_MS = 30 * 60_000;
const CACHE_MAX = 300;
const cache = new Map<string, { at: number; data: unknown[] }>();
export const clearStickerCache = (): void => cache.clear();

export class StickerError extends Error {}

async function graphList(path: string, params: Record<string, string>, fetchFn: typeof fetch, now: () => number): Promise<unknown[]> {
  const e = integ();
  if (!e.META_APP_ID || !e.META_APP_SECRET) throw new StickerError('chưa cấu hình app Meta');
  const key = `${path}?${new URLSearchParams(params).toString()}`;
  const hit = cache.get(key);
  if (hit && now() - hit.at < TTL_MS) return hit.data;
  const url = new URL(`https://graph.facebook.com/${e.META_GRAPH_VERSION}/${path}`);
  for (const [k, v] of Object.entries({ ...params, locale: 'vi_VN', access_token: `${e.META_APP_ID}|${e.META_APP_SECRET}` })) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  } catch {
    throw new StickerError('không kết nối được tới Meta');
  }
  const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
  if (!res.ok || !body || !Array.isArray(body.data)) throw new StickerError(`Meta trả lỗi ${res.status}`);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, { at: now(), data: body.data });
  return body.data;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function toStickers(rows: unknown[]): MetaSticker[] {
  const out: MetaSticker[] = [];
  for (const r of rows) {
    if (!isRec(r)) continue;
    const id = str(r.id, 20);
    const image = str(r.image_url, 1000);
    if (STICKER_ID_RE.test(id) && isStickerImageUrl(image)) out.push({ id, name: str(r.name, 200), image_url: image });
  }
  return out;
}

export interface StickerDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** Tìm nhãn dán theo từ khoá (Meta yêu cầu ít nhất 2 ký tự). */
export async function searchStickers(q: string, deps: StickerDeps = {}): Promise<MetaSticker[]> {
  const term = q.trim().slice(0, 60);
  if (term.length < 2) return [];
  return toStickers(await graphList('sticker_search', { q: term }, deps.fetchFn ?? fetch, deps.now ?? Date.now));
}

/** Danh sách bộ nhãn dán (tên, số nhãn dán, ảnh đại diện). */
export async function listStickerPacks(deps: StickerDeps = {}): Promise<MetaStickerPack[]> {
  const rows = await graphList('sticker_packs', {}, deps.fetchFn ?? fetch, deps.now ?? Date.now);
  const out: MetaStickerPack[] = [];
  for (const r of rows) {
    if (!isRec(r)) continue;
    const id = str(r.id, 20);
    const preview = str(r.preview_image_url, 1000);
    if (STICKER_ID_RE.test(id) && isStickerImageUrl(preview)) out.push({ id, name: str(r.name, 120), count: Math.max(0, Math.trunc(Number(r.sticker_count) || 0)), preview_url: preview });
  }
  return out;
}

/** Nhãn dán của một bộ. */
export async function listPackStickers(packId: string, deps: StickerDeps = {}): Promise<MetaSticker[]> {
  if (!STICKER_ID_RE.test(packId)) return [];
  return toStickers(await graphList(`sticker_packs/${packId}/stickers`, {}, deps.fetchFn ?? fetch, deps.now ?? Date.now));
}
