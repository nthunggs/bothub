// Đọc thẻ của một tin Messenger/Instagram từ Graph (GET /{mã tin}?fields=shares{template}). Webhook của Meta chỉ kèm nội dung thẻ sản phẩm khi app có quyền
// catalog_management; Graph thì trả đủ (id, retailer_id, image_url, name, price). Trường `attachments` của Graph không trả gì cho loại tin này.
// Không ghi URL, token hay nội dung thẻ ra log.
import { env } from '../../config.js';
import { cardsFromGraphMessage, type SharedCard } from '../../inbox/shared-cards.js';
import type { MetaCredential } from './send.js';

export const GRAPH_SHARES_FIELDS = 'message,shares{link,name,description,template}';

export type SharedCardsResult =
  | { ok: true; cards: SharedCard[] }
  | { ok: false; reason: 'no_credential' | 'not_found' | 'rate_limited' | 'graph_error' };

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Thẻ của tin theo mã tin. Tin không có thẻ thì ok với danh sách rỗng; lỗi mạng, hạn mức, mã tin không còn thì báo lý do để bên gọi quyết định thử lại hay bỏ. */
export async function fetchSharedCards(
  account: string, messageId: string,
  deps: { credentialFor: (account: string) => Promise<MetaCredential | null>; fetchFn?: typeof fetch; timeoutMs?: number },
): Promise<SharedCardsResult> {
  const cred = await deps.credentialFor(account).catch(() => null);
  if (!cred) return { ok: false, reason: 'no_credential' };
  const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(messageId)}`);
  url.search = new URLSearchParams({ fields: GRAPH_SHARES_FIELDS }).toString();
  let res: Response;
  try {
    res = await (deps.fetchFn ?? fetch)(url, { headers: { Authorization: `Bearer ${cred.token}` }, signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000), redirect: 'error' });
  } catch {
    return { ok: false, reason: 'graph_error' };
  }
  const j = rec(await res.json().catch(() => null));
  const err = rec(j?.error);
  if (!res.ok || !j || err) {
    const code = err?.code;
    if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80006) return { ok: false, reason: 'rate_limited' };
    return { ok: false, reason: res.status === 404 || code === 100 || code === 803 ? 'not_found' : 'graph_error' };
  }
  return { ok: true, cards: cardsFromGraphMessage(j) };
}
