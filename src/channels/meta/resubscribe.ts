// Đăng ký lại webhook (subscribed_apps) cho mọi page Facebook đã nối, với danh sách field hiện tại (PAGE_WEBHOOK_FIELDS).
// Chạy một lần sau khi thêm field mới (vd. messaging_referrals). Không bao giờ in token.
import { query } from '../../db/index.js';
import { decrypt } from '../../lib/crypto.js';
import { subscribePage } from './graph.js';

export interface MetaPageCred {
  /** Id page Facebook (Instagram gắn kèm dùng chung page này) */
  fbPageId: string;
  name: string;
  token: string;
}

export interface ResubscribeResult {
  ok: number;
  failed: { name: string; error: string }[];
}

/** Page Facebook đã nối, mỗi page một lần cho mỗi app Meta (tài khoản Instagram gắn kèm dùng chung token page của cùng app). */
export async function listConnectedFacebookPages(): Promise<MetaPageCred[]> {
  const rows = await query<{ account_id: string; token_enc: string; info: Record<string, unknown> | null; meta_app_id: string | null }>(
    "SELECT account_id, token_enc, info, meta_app_id FROM channel_credentials WHERE kind='meta' ORDER BY account_id",
  );
  const seen = new Map<string, MetaPageCred>();
  for (const r of rows) {
    const platform = r.info?.platform;
    if (platform === 'whatsapp') continue;
    const fbPageId = typeof r.info?.facebook_page_id === 'string' ? r.info.facebook_page_id : r.account_id;
    // Token mỗi app đăng ký cho chính app đó, nên khoá theo (app, page)
    const key = `${r.meta_app_id ?? ''}:${fbPageId}`;
    // Ưu tiên dòng của chính page Facebook (tên đúng) hơn dòng Instagram gắn kèm
    if (seen.has(key) && platform === 'instagram') continue;
    const name = typeof r.info?.name === 'string' && r.info.name ? r.info.name : fbPageId;
    seen.set(key, { fbPageId, name, token: decrypt(r.token_enc) });
  }
  return [...seen.values()];
}

export async function resubscribePages(
  deps: { list?: () => Promise<MetaPageCred[]>; subscribe?: (pageId: string, token: string) => Promise<void> } = {},
): Promise<ResubscribeResult> {
  const pages = await (deps.list ?? listConnectedFacebookPages)();
  const subscribe = deps.subscribe ?? subscribePage;
  const out: ResubscribeResult = { ok: 0, failed: [] };
  for (const p of pages) {
    try {
      await subscribe(p.fbPageId, p.token);
      out.ok++;
    } catch (e) {
      // Thông báo lỗi của GraphError không chứa token
      out.failed.push({ name: p.name, error: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
}
