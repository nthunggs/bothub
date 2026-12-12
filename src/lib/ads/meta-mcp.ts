// Đọc tài khoản, chỉ số theo ngày và mẫu quảng cáo từ MCP quảng cáo của Meta (https://mcp.facebook.com/ads). Chỉ dùng công cụ đọc.
// Dạng trả về đã đối chiếu với máy chủ thật ngày 08/12/2026:
//  - ads_get_ad_accounts → { ad_accounts: [{ ad_account_id, ad_account_name, business_name, account_status, is_queryable, not_queryable_reason,
//    is_ads_mcp_enabled, is_ads_mcp_disabled_reason, currency }], next_cursor }
//  - ads_get_ad_entities (level ad, time_increment "1") → { ad_entities: "<chuỗi JSON của mảng>", pagination: { next_cursor } }; mỗi dòng một quảng cáo một ngày:
//    date_start, id, name, creative_id, effective_status, campaign_name, adset_name, amount_spent { value, unit }, impressions, clicks,
//    omni_purchase, omni_purchase_values { value, unit }, "actions:onsite_conversion.messaging_conversation_started_7d"
//  - ads_get_creatives (creative_ids) → { ad_creatives: [{ id, name, title, body, thumbnail_url, effective_object_story_id }] }
// Máy chủ đòi client_conversation_id (20 ký tự) ở mọi lệnh; scheduled_task_run = true cho lượt chạy theo lịch.
import { randomBytes } from 'node:crypto';
import type { McpSession } from '../mcp/http-client.js';

export const META_ADS_MCP_URL = 'https://mcp.facebook.com/ads';
const MSG_STARTED = 'actions:onsite_conversion.messaging_conversation_started_7d';
const AD_FIELDS = ['id', 'name', 'creative_id', 'effective_status', 'campaign_name', 'adset_name', 'amount_spent', 'impressions', 'clicks', 'omni_purchase', 'omni_purchase_values', MSG_STARTED];
const CREATIVE_FIELDS = ['id', 'name', 'title', 'body', 'thumbnail_url', 'effective_object_story_id'];
export const ADS_PAGE_LIMIT = 100;
export const ADS_MAX_PAGES = 40;
const ACCOUNT_MAX_PAGES = 10;

export interface AdAccountInfo {
  externalId: string;
  name: string;
  businessName: string | null;
  currency: string | null;
  status: string | null;
  queryable: boolean;
  note: string | null;
}

export interface AdDayRow {
  adId: string;
  day: string;
  name: string | null;
  campaignName: string | null;
  adsetName: string | null;
  creativeId: string | null;
  effectiveStatus: string | null;
  spend: number;
  currency: string | null;
  impressions: number;
  clicks: number;
  messagingStarted: number;
  purchases: number;
  purchaseValue: number;
}

export interface CreativeInfo {
  id: string;
  name: string | null;
  title: string | null;
  body: string | null;
  thumbnailUrl: string | null;
  postId: string | null;
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : null);
const num = (v: unknown): number => {
  const n = Number(isRec(v) ? v.value : v);
  return Number.isFinite(n) ? n : 0;
};
const unit = (v: unknown): string | null => (isRec(v) ? str(v.unit, 8) : null);
/** Mảng nằm trong trường `key`: có khi là mảng, có khi là chuỗi JSON của mảng */
function arr(payload: unknown, key: string): Record<string, unknown>[] {
  let v = isRec(payload) ? payload[key] : null;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      v = null;
    }
  }
  return Array.isArray(v) ? v.filter(isRec) : [];
}

/** Mã hội thoại 20 ký tự chữ và số mà MCP của Meta đòi; mỗi lượt đồng bộ dùng một mã */
export const newConversationId = (): string => randomBytes(15).toString('base64').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 20);

export function parseAdAccounts(payload: unknown): AdAccountInfo[] {
  return arr(payload, 'ad_accounts').flatMap((a) => {
    const externalId = str(a.ad_account_id, 40);
    if (!externalId) return [];
    const mcpOff = a.is_ads_mcp_enabled === false;
    return [{
      externalId,
      name: str(a.ad_account_name, 200) ?? externalId,
      businessName: str(a.business_name, 200),
      currency: str(a.currency, 8),
      status: str(a.account_status, 40),
      queryable: a.is_queryable !== false && !mcpOff,
      note: str(mcpOff ? a.is_ads_mcp_disabled_reason : a.not_queryable_reason, 300),
    }];
  });
}

export function parseAdDayRows(payload: unknown): AdDayRow[] {
  return arr(payload, 'ad_entities').flatMap((r) => {
    const adId = str(r.id, 40);
    const day = str(r.date_start, 10);
    if (!adId || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    return [{
      adId, day,
      name: str(r.name, 300), campaignName: str(r.campaign_name, 300), adsetName: str(r.adset_name, 300),
      creativeId: str(r.creative_id, 40), effectiveStatus: str(r.effective_status, 40),
      spend: num(r.amount_spent), currency: unit(r.amount_spent),
      impressions: Math.round(num(r.impressions)), clicks: Math.round(num(r.clicks)),
      messagingStarted: Math.round(num(r[MSG_STARTED])),
      purchases: num(r.omni_purchase), purchaseValue: num(r.omni_purchase_values),
    }];
  });
}

export function parseCreatives(payload: unknown): CreativeInfo[] {
  return arr(payload, 'ad_creatives').flatMap((c) => {
    const id = str(c.id, 40);
    if (!id) return [];
    const thumb = str(c.thumbnail_url, 2000);
    return [{ id, name: str(c.name, 300), title: str(c.title, 300), body: str(c.body, 600), thumbnailUrl: thumb && /^https:\/\//.test(thumb) ? thumb : null, postId: str(c.effective_object_story_id, 80) }];
  });
}

const nextCursor = (payload: unknown): string | null => {
  if (!isRec(payload)) return null;
  const p = isRec(payload.pagination) ? payload.pagination.next_cursor : payload.next_cursor;
  return typeof p === 'string' && p ? p : null;
};

export interface MetaAdsReader {
  listAccounts(): Promise<AdAccountInfo[]>;
  /** Chỉ số từng quảng cáo từng ngày trong khoảng [since, until] (YYYY-MM-DD, theo múi giờ tài khoản) */
  adsDaily(accountExternalId: string, since: string, until: string): Promise<AdDayRow[]>;
  creatives(ids: string[]): Promise<CreativeInfo[]>;
}

export function metaAdsReader(session: McpSession, opts: { scheduled: boolean }): MetaAdsReader {
  const base = { client_conversation_id: newConversationId(), scheduled_task_run: opts.scheduled, advertiser_job: 'report_measure_or_look_up' };
  return {
    async listAccounts() {
      const out: AdAccountInfo[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < ACCOUNT_MAX_PAGES; i++) {
        const payload = await session.callTool('ads_get_ad_accounts', { ...base, limit: 50, ...(cursor ? { cursor } : {}) });
        out.push(...parseAdAccounts(payload));
        cursor = nextCursor(payload);
        if (!cursor) break;
      }
      return out;
    },
    async adsDaily(accountExternalId, since, until) {
      const out: AdDayRow[] = [];
      // Tham số phải giữ nguyên giữa các trang, chỉ đổi cursor
      const args = {
        ...base, ad_account_id: accountExternalId, level: 'ad', fields: AD_FIELDS, time_range: JSON.stringify({ since, until }), time_increment: '1',
        limit: ADS_PAGE_LIMIT, include_additional_context: false, reporting_purpose: ['metric_lookup'],
      };
      let cursor: string | null = null;
      for (let i = 0; i < ADS_MAX_PAGES; i++) {
        const payload = await session.callTool('ads_get_ad_entities', { ...args, ...(cursor ? { cursor } : {}) });
        out.push(...parseAdDayRows(payload));
        cursor = nextCursor(payload);
        if (!cursor) break;
      }
      return out;
    },
    async creatives(ids) {
      const out: CreativeInfo[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        out.push(...parseCreatives(await session.callTool('ads_get_creatives', { ...base, creative_ids: ids.slice(i, i + 100), fields: CREATIVE_FIELDS })));
      }
      return out;
    },
  };
}
