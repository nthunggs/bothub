// Nguồn quảng cáo của hội thoại: dạng lưu ở conversations.source_ref và meta của tin đầu.
import type { AdRef } from './types.js';

const clip = (s: string | undefined, n: number): string | undefined => (s ? s.slice(0, n) : undefined);
const https = (s: string | undefined): string | undefined => (s && s.length <= 2000 && s.startsWith('https://') ? s : undefined);

/** Chuẩn hoá độ dài và chỉ giữ địa chỉ https; trả null khi không có mã. */
export function cleanAd(a: AdRef): AdRef | null {
  const id = clip(a.id, 100);
  if (!id) return null;
  const post = a.post && /^[0-9_]{5,60}$/.test(a.post) ? a.post : undefined;
  return { type: a.type ?? 'ad', id, ...(a.title ? { title: clip(a.title, 200) } : {}), ...(https(a.photo) ? { photo: https(a.photo) } : {}), ...(https(a.url) ? { url: https(a.url) } : {}), ...(post ? { post } : {}), platform: a.platform, at: a.at };
}

/** Giá trị ghi vào conversations.source_ref. */
export const adSourceRef = (a: AdRef): Record<string, unknown> => ({ ...a, type: a.type ?? 'ad' });

/** Meta của tin đầu sau khi khách bấm quảng cáo; ad_id chỉ có khi là quảng cáo (bộ lọc "Nguồn quảng cáo" dựa vào đó). */
export function adMessageMeta(a: AdRef): Record<string, unknown> {
  if (a.type === 'link') return { link_ref: a.id };
  return a.type === 'post' ? { source_post_id: a.id } : { ad_id: a.id, ...(a.title ? { ad_title: a.title } : {}) };
}
