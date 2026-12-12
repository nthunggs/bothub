// Đồng bộ chỉ số quảng cáo theo ngày từ một tài khoản quảng cáo đã bật vào ad_insights_daily và ad_entities.
// Đọc lại ngày nào thì ghi đè ngày đó (Meta còn cộng thêm đơn vào các ngày trước theo cửa sổ ghi nhận).
import { one, query } from '../../db/index.js';
import { freshAccessToken } from './mcp-login.js';
import { McpError, openMcp, type McpSession } from '../mcp/http-client.js';
import { metaAdsReader, type AdDayRow, type CreativeInfo, type MetaAdsReader } from './meta-mcp.js';

export interface AdsSyncResult {
  ok: boolean;
  rows: number;
  ads: number;
  note: string | null;
}

interface AccountRow {
  id: number;
  external_id: string;
  enabled: boolean;
  connection_id: number;
  server_url: string;
  token_enc: string;
  auth_kind: string;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  oauth_client_id: string | null;
}

export interface AdsSyncDeps {
  open: (serverUrl: string, token: string) => Promise<McpSession>;
  reader: (session: McpSession) => MetaAdsReader;
}

export const defaultAdsSyncDeps = (scheduled: boolean): AdsSyncDeps => ({
  open: (url, token) => openMcp(url, token),
  reader: (session) => metaAdsReader(session, { scheduled }),
});

/** Lời báo lỗi gọn cho màn Cài đặt; không chứa mã truy cập */
export const syncErrorNote = (e: unknown): string => (e instanceof McpError ? e.message : 'Lỗi khi đọc số liệu quảng cáo').slice(0, 300);

async function saveRows(accountId: number, rows: AdDayRow[]): Promise<void> {
  if (!rows.length) return;
  await query(
    `INSERT INTO ad_insights_daily (ad_id, day, account_id, spend, currency, impressions, clicks, messaging_started, purchases, purchase_value, synced_at)
     SELECT * FROM unnest($1::text[], $2::date[], $3::bigint[], $4::numeric[], $5::text[], $6::bigint[], $7::bigint[], $8::int[], $9::numeric[], $10::numeric[], $11::timestamptz[])
     ON CONFLICT (ad_id, day) DO UPDATE SET account_id=EXCLUDED.account_id, spend=EXCLUDED.spend, currency=EXCLUDED.currency, impressions=EXCLUDED.impressions,
       clicks=EXCLUDED.clicks, messaging_started=EXCLUDED.messaging_started, purchases=EXCLUDED.purchases, purchase_value=EXCLUDED.purchase_value, synced_at=EXCLUDED.synced_at`,
    [
      rows.map((r) => r.adId), rows.map((r) => r.day), rows.map(() => accountId), rows.map((r) => r.spend), rows.map((r) => r.currency), rows.map((r) => r.impressions),
      rows.map((r) => r.clicks), rows.map((r) => r.messagingStarted), rows.map((r) => r.purchases), rows.map((r) => r.purchaseValue), rows.map(() => new Date().toISOString()),
    ],
  );
  // Tên, chiến dịch, trạng thái: lấy dòng của ngày mới nhất cho mỗi quảng cáo
  const latest = new Map<string, AdDayRow>();
  for (const r of rows) if (!latest.has(r.adId) || latest.get(r.adId)!.day < r.day) latest.set(r.adId, r);
  const ads = [...latest.values()];
  await query(
    `INSERT INTO ad_entities (ad_id, account_id, name, campaign_name, adset_name, creative_id, effective_status, updated_at)
     SELECT a, $2::bigint, n, c, s, cr, st, now() FROM unnest($1::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) AS t(a, n, c, s, cr, st)
     ON CONFLICT (ad_id) DO UPDATE SET account_id=EXCLUDED.account_id, name=EXCLUDED.name, campaign_name=EXCLUDED.campaign_name, adset_name=EXCLUDED.adset_name,
       creative_id=EXCLUDED.creative_id, effective_status=EXCLUDED.effective_status, updated_at=now()`,
    [ads.map((r) => r.adId), accountId, ads.map((r) => r.name), ads.map((r) => r.campaignName), ads.map((r) => r.adsetName), ads.map((r) => r.creativeId), ads.map((r) => r.effectiveStatus)],
  );
}

async function saveCreatives(accountId: number, list: CreativeInfo[]): Promise<void> {
  for (const c of list) {
    await query('UPDATE ad_entities SET creative_name=$3, title=$4, body=$5, thumbnail_url=$6, post_id=$7, updated_at=now() WHERE account_id=$1 AND creative_id=$2', [
      accountId, c.id, c.name, c.title, c.body, c.thumbnailUrl, c.postId,
    ]);
  }
}

/** Đồng bộ một tài khoản trong khoảng ngày [since, until]. Lỗi được ghi vào tài khoản và trả về, không ném. */
export async function syncAdsAccount(accountId: number, since: string, until: string, deps: AdsSyncDeps): Promise<AdsSyncResult> {
  const acc = await one<AccountRow>(
    `SELECT a.id::int AS id, a.external_id, a.enabled, c.id::int AS connection_id, c.server_url, c.token_enc, c.auth_kind, c.refresh_token_enc, c.token_expires_at, c.oauth_client_id
     FROM ads_accounts a JOIN ads_connections c ON c.id = a.connection_id WHERE a.id=$1`,
    [accountId],
  );
  if (!acc) return { ok: false, rows: 0, ads: 0, note: 'Không thấy tài khoản quảng cáo' };
  let result: AdsSyncResult;
  try {
    const session = await deps.open(acc.server_url, await freshAccessToken({ ...acc, id: acc.connection_id }));
    const reader = deps.reader(session);
    const rows = await reader.adsDaily(acc.external_id, since, until);
    await saveRows(acc.id, rows);
    const creativeIds = [...new Set(rows.map((r) => r.creativeId).filter((c): c is string => !!c))];
    // Ảnh nhỏ của Meta là đường dẫn có hạn: lần nào đồng bộ cũng lấy lại cho các mẫu đang có số liệu
    if (creativeIds.length) await saveCreatives(acc.id, await reader.creatives(creativeIds));
    result = { ok: true, rows: rows.length, ads: new Set(rows.map((r) => r.adId)).size, note: null };
  } catch (e) {
    result = { ok: false, rows: 0, ads: 0, note: syncErrorNote(e) };
  }
  await query('UPDATE ads_accounts SET last_sync_at=now(), last_sync_ok=$2, last_sync_note=$3 WHERE id=$1', [acc.id, result.ok, result.note]);
  return result;
}

export const enabledAdsAccountIds = async (): Promise<number[]> => (await query<{ id: number }>('SELECT id::int AS id FROM ads_accounts WHERE enabled AND queryable ORDER BY id')).map((r) => r.id);
