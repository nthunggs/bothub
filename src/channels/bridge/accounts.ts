// Danh sách gian đã nối bên app nguồn (GET /internal/bot/accounts, phụ lục hợp đồng 03/12/2026 (4)),
// để hộp "Thêm gian" cho chọn bằng dropdown thay vì gõ bí danh. Chỉ đọc; không log tên gian hay dữ liệu khách.
import { allowedMediaUrl } from '../../inbox/media.js';
import type { BridgeSource } from '../../inbox/types.js';
import { bridgeTarget } from './client.js';
import { bridgeHeaders } from './signature.js';

export interface BridgeAccount {
  account: string;
  name: string;
  bot_enabled: boolean;
  chat_ready: boolean;
  /** Logo gian (https, chỉ CDN nền tảng cho phép); dùng điền logo cho gian chưa có */
  logo: string | null;
}

/** null = app nguồn chưa có lệnh này hoặc chưa cấu hình (bot gợi ý theo tin đã nhận như trước) */
export type BridgeAccountsResult = BridgeAccount[] | null;

const CACHE_MS = 60_000;
const TIMEOUT_MS = 8_000;
const ACCOUNT_RE = /^[a-z0-9:_.-]{2,64}$/i;
const cache = new Map<BridgeSource, { at: number; value: BridgeAccountsResult }>();

/** Tên nguồn trong hợp đồng: bình luận TikTok là 'tiktok' */
function contractSource(s: BridgeSource): string {
  return s === 'tiktok_comment' ? 'tiktok' : s;
}

/** Giữ đúng các trường hợp đồng, cắt độ dài, bỏ dòng sai bí danh */
export function sanitizeAccounts(body: unknown): BridgeAccount[] | null {
  const list = (body as { ok?: unknown; accounts?: unknown } | null)?.accounts;
  if ((body as { ok?: unknown } | null)?.ok !== true || !Array.isArray(list)) return null;
  const out: BridgeAccount[] = [];
  const seen = new Set<string>();
  for (const raw of list.slice(0, 200)) {
    const r = raw as Record<string, unknown>;
    const account = typeof r.account === 'string' ? r.account.trim() : '';
    if (!ACCOUNT_RE.test(account) || seen.has(account)) continue;
    seen.add(account);
    const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 120) : account;
    const logo = allowedMediaUrl(r.logo)?.toString() ?? null;
    out.push({ account, name, bot_enabled: r.bot_enabled === true, chat_ready: r.chat_ready !== false, logo });
  }
  return out;
}

export async function fetchBridgeAccounts(source: BridgeSource, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<BridgeAccountsResult> {
  const hit = cache.get(source);
  if (hit && now - hit.at < CACHE_MS) return hit.value;
  const { base, secret } = bridgeTarget(source);
  let value: BridgeAccountsResult = null;
  if (base && secret) {
    try {
      const url = new URL('/internal/bot/accounts', base);
      url.searchParams.set('source', contractSource(source));
      const res = await fetchFn(url, { headers: bridgeHeaders(secret, ''), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
      value = res.ok ? sanitizeAccounts(await res.json().catch(() => null)) : null;
    } catch {
      value = null;
    }
  }
  cache.set(source, { at: now, value });
  return value;
}

/** Cho test */
export function clearBridgeAccountsCache(): void {
  cache.clear();
}
