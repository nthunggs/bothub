// Tải tin cũ hơn của hội thoại Messenger/Instagram từ Meta (hộp thư chỉ có tin từ lúc kết nối page): POST /conversations/:id/load-older.
// - Cùng quyền với trả lời hội thoại (guard 'reply'). Chỉ kênh meta, nền tảng facebook hoặc instagram, hội thoại hộp thư; kênh khác 400.
// - Tìm hội thoại của khách trên Graph (edge /conversations với user_id, như tra tên khách), lấy tối đa 100 tin cũ hơn tin cũ nhất hộp thư đang có
//   (đi ngược theo paging.next), ghi qua đường ingest có sẵn với meta.backfill = true: không bot, không báo, không chưa đọc, không đổi
//   last_message_at, trạng thái hay giờ chờ; chống trùng theo mã tin của nền tảng; giữ giờ gốc và đúng người gửi (page hay khách).
// - Mỗi hội thoại một lần tải tại một thời điểm (409 nếu đang tải); mỗi người tối đa LOAD_OLDER_PER_WINDOW lần trong 5 phút (429).
// Nhật ký chỉ ghi mã và số tin. Không ghi token hay nội dung tin ra log.
import { Hono } from 'hono';
import { env } from '../../config.js';
import { one } from '../../db/index.js';
import { credentialFor, type MetaCredential } from '../../channels/meta/send.js';
import { inboxRepo } from '../../inbox/repo.js';
import { GRAPH_MSG_FIELDS as MSG_FIELDS, parseGraphMessages as parseMessages, type GraphMsg } from '../../channels/meta/graph-conversation.js';
import type { InboundMessage } from '../../inbox/types.js';
import type { Platform } from '../../shared/types.js';
import { audit } from '../audit.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError, idParam } from '../util.js';
import { guard, loadConv } from './inbox.js';

export const LOAD_OLDER_BATCH = 100;
export const LOAD_OLDER_MAX_PAGES = 10;
export const LOAD_OLDER_PER_WINDOW = 20;
export const LOAD_OLDER_WINDOW_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

export interface LoadOlderDeps {
  fetchFn?: typeof fetch;
  credentialFor?: (account: string) => Promise<MetaCredential | null>;
  ingest?: typeof inboxRepo.ingest;
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const inFlight = new Set<number>();
const recent = new Map<number, number[]>();
export const resetLoadOlderLimits = (): void => { inFlight.clear(); recent.clear(); };

function takeSlot(userId: number): void {
  const now = Date.now();
  const hits = (recent.get(userId) ?? []).filter((t) => now - t < LOAD_OLDER_WINDOW_MS);
  if (hits.length >= LOAD_OLDER_PER_WINDOW) {
    recent.set(userId, hits);
    throw new HttpError(429, `Bạn đã tải tin cũ ${LOAD_OLDER_PER_WINDOW} lần trong 5 phút. Đợi một lúc rồi tải tiếp.`);
  }
  recent.set(userId, [...hits, now]);
}

export function loadOlderRoutes(deps: LoadOlderDeps = {}): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const fetchFn = deps.fetchFn ?? fetch;
  const credFor = deps.credentialFor ?? credentialFor;
  const ingest = deps.ingest ?? inboxRepo.ingest;

  const get = async (url: URL | string, token: string): Promise<Record<string, unknown>> => {
    let res: Response;
    try {
      res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    } catch {
      throw new HttpError(502, 'Không gọi được Meta (mạng hoặc quá thời gian chờ), thử lại sau');
    }
    const j = rec(await res.json().catch(() => null));
    if (!res.ok || !j || j.error) {
      const code = rec(j?.error)?.code;
      throw new HttpError(502, code === 190 || code === 102 ? 'Token của page đã hết hạn, kết nối lại page' : code === 10 || code === 200 ? 'Page chưa có quyền đọc tin cũ' : 'Meta chưa trả được tin cũ, thử lại sau');
    }
    return j;
  };

  r.post('/conversations/:id/load-older', async (c) => {
    const convId = idParam(c);
    const user = c.get('user');
    const conv = await loadConv(convId, user);
    guard(conv, user, 'reply');
    const row = await one<{ source: string; customer_external_id: string | null; oldest: string | null }>(
      'SELECT c.source, c.customer_external_id, (SELECT min(m.at) FROM messages m WHERE m.conversation_id = c.id) AS oldest FROM conversations c WHERE c.id=$1',
      [convId],
    );
    if (!row || conv.channel_kind !== 'meta' || (conv.platform !== 'facebook' && conv.platform !== 'instagram') || row.source !== 'inbox' || !conv.external_id.startsWith('m:')) {
      throw new HttpError(400, 'Kênh này chưa hỗ trợ tải tin cũ');
    }
    const customerId = conv.external_id.slice(2);
    if (inFlight.has(convId)) throw new HttpError(409, 'Đang tải tin cũ của hội thoại này, đợi một chút');
    takeSlot(user.id);
    inFlight.add(convId);
    try {
      const cred = await credFor(conv.account).catch(() => null);
      if (!cred) throw new HttpError(502, 'Page chưa có token kết nối, chưa tải được tin cũ');
      const oldestMs = row.oldest ? new Date(row.oldest).getTime() : Date.now() + 1000;
      const base = `https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(cred.facebookPageId)}/conversations`;
      const start = new URL(base);
      start.search = new URLSearchParams({
        platform: conv.platform === 'instagram' ? 'instagram' : 'messenger', user_id: customerId, fields: `messages.limit(${LOAD_OLDER_BATCH}){${MSG_FIELDS}}`,
      }).toString();
      const found = await get(start, cred.token);
      const first = rec(Array.isArray(found.data) ? (found.data as unknown[])[0] : null);
      const older: GraphMsg[] = [];
      let more = false;
      let page = rec(first?.messages);
      for (let i = 0; page && i < LOAD_OLDER_MAX_PAGES; i++) {
        for (const m of parseMessages(page.data)) if (new Date(m.at).getTime() < oldestMs) older.push(m);
        const next = str(rec(page.paging)?.next);
        more = !!next;
        if (older.length >= LOAD_OLDER_BATCH || !next || !next.startsWith('https://graph.facebook.com/')) break;
        page = await get(next, cred.token);
      }
      // Giữ LOAD_OLDER_BATCH tin cũ hơn gần nhất; phần còn lại (tin cũ nữa) để lần sau
      older.sort((a, b) => b.at.localeCompare(a.at));
      if (older.length > LOAD_OLDER_BATCH) more = true;
      const batch = older.slice(0, LOAD_OLDER_BATCH).reverse();
      const pageIds = new Set([conv.account, cred.facebookPageId]);
      let added = 0;
      for (const m of batch) {
        const fromPage = m.fromId !== null && pageIds.has(m.fromId);
        const msg: InboundMessage = {
          channel: 'meta', account: conv.account, platform: conv.platform as Platform, source: 'inbox', conversationId: conv.external_id, messageId: m.id,
          sender: fromPage ? 'staff' : 'customer', text: m.text, attachments: m.attachments, customerId: fromPage ? null : (row.customer_external_id ?? customerId),
          customerName: null, at: m.at, meta: { backfill: true }, dedupeKey: `meta:${conv.platform}:${m.id}`,
        };
        if ((await ingest(conv.page_id, msg)).inserted) added++;
      }
      const oldestAt = batch[0]?.at ?? (row.oldest ? new Date(row.oldest).toISOString() : null);
      await audit(user.id, 'CONVERSATION_LOAD_OLDER', 'conversation', convId, undefined, { conversation_id: convId, added, fetched: batch.length, has_more: more });
      c.header('Cache-Control', 'private, no-store');
      return c.json({ added, has_more: more, oldest_at: oldestAt });
    } finally {
      inFlight.delete(convId);
    }
  });

  return r;
}
