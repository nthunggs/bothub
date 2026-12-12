// Đọc lại hội thoại Messenger/Instagram từ Graph sau khi khách nhắn, để lấy các tin tự động của Meta mà webhook không đẩy
// (lời chào và câu trả lời soạn sẵn của quảng cáo, câu hỏi thường gặp, tin trả lời tự động của Page).
// Mỗi hội thoại gộp một lượt sau SYNC_DELAY_MS; có trần số lượt mỗi phút cho mỗi page. Lỗi Meta thì bỏ qua lượt đó (tin khách vẫn xử lý bình thường).
// Nhật ký chỉ ghi mã hội thoại và số tin, không ghi token hay nội dung.
import { env } from '../../config.js';
import { one, query } from '../../db/index.js';
import { classifyAuto, isInboxApp, isMetaAutoText, isOpeningGreeting, learnedHashes, metaAutoRepo, patternHash, reconcileLateAuto, type AutoCandidate } from '../../inbox/meta-auto.js';
import { GRAPH_MSG_FIELDS, parseGraphMessages } from './graph-conversation.js';
import type { MetaCredential } from './send.js';

export const SYNC_DELAY_MS = 6000;
/** Lượt đọc thứ hai sau lượt đầu: câu trả lời soạn sẵn của nút có khi về sau tin khách vài giây và Graph trả chậm hơn nữa */
export const SYNC_FOLLOW_UP_MS = 20_000;
/** Tin chưa có trong hộp thư phải cũ ít nhất chừng này mới coi là webhook không đẩy (tin người gửi thì webhook về trong 1 đến 2 giây) */
export const UNPUSHED_MIN_AGE_MS = 5000;
export const SYNC_LOOKBACK_MS = 15 * 60_000;
export const SYNC_PER_MINUTE = 30;
const SYNC_FETCH = 25;
const TIMEOUT_MS = 10_000;

export interface AutoSyncDeps {
  credentialFor: (account: string) => Promise<MetaCredential | null>;
  fetchFn?: typeof fetch;
  now?: () => Date;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
  delayMs?: number;
  followUpMs?: number;
}

export interface AutoSyncResult { added: number; flagged: number; skipped?: string }

interface ConvRow { id: number; page_id: number; customer_name: string | null; external_id: string; source: string; account: string | null; platform: string; channel_kind: string }

export function createAutoSync(deps: AutoSyncDeps) {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? (() => new Date());
  const pending = new Map<number, NodeJS.Timeout>();
  const hits = new Map<string, number[]>();

  /** Đọc lại một hội thoại ngay: ghi tin tự động còn thiếu, gắn cờ tin tự động đã có. */
  async function run(conversationId: number): Promise<AutoSyncResult> {
    const conv = await one<ConvRow>(
      `SELECT c.id, c.page_id, c.customer_name, c.external_id, c.source, p.external_id AS account, p.platform, p.channel_kind
       FROM conversations c JOIN pages p ON p.id = c.page_id WHERE c.id=$1`,
      [conversationId],
    );
    if (!conv || conv.channel_kind !== 'meta' || !conv.account || conv.source !== 'inbox' || !conv.external_id.startsWith('m:') || (conv.platform !== 'facebook' && conv.platform !== 'instagram')) {
      return { added: 0, flagged: 0, skipped: 'kênh không hỗ trợ' };
    }
    const t = now().getTime();
    const recent = (hits.get(conv.account) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= SYNC_PER_MINUTE) {
      hits.set(conv.account, recent);
      return { added: 0, flagged: 0, skipped: 'quá trần mỗi phút' };
    }
    hits.set(conv.account, [...recent, t]);
    const cred = await deps.credentialFor(conv.account).catch(() => null);
    if (!cred) return { added: 0, flagged: 0, skipped: 'page chưa có token' };

    const url = new URL(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(cred.facebookPageId)}/conversations`);
    url.search = new URLSearchParams({
      platform: conv.platform === 'instagram' ? 'instagram' : 'messenger', user_id: conv.external_id.slice(2), fields: `messages.limit(${SYNC_FETCH}){${GRAPH_MSG_FIELDS}}`,
    }).toString();
    let body: Record<string, unknown> | null = null;
    try {
      const res = await fetchFn(url, { headers: { Authorization: `Bearer ${cred.token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
      body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || !body || body.error) return { added: 0, flagged: 0, skipped: 'Meta không trả tin' };
    } catch {
      return { added: 0, flagged: 0, skipped: 'không gọi được Meta' };
    }
    const first = Array.isArray(body.data) ? (body.data[0] as Record<string, unknown> | undefined) : undefined;
    const msgs = parseGraphMessages((first?.messages as Record<string, unknown> | undefined)?.data).filter((m) => t - new Date(m.at).getTime() <= SYNC_LOOKBACK_MS);
    if (!msgs.length) return { added: 0, flagged: 0 };

    const have = await query<{ id: number; external_id: string; sender: string; staff_user_id: number | null; auto: string | null; app_id: string | null }>(
      `SELECT id, external_id, sender, staff_user_id, meta->>'auto' AS auto, meta->>'app_id' AS app_id FROM messages WHERE conversation_id=$1 AND external_id = ANY($2::text[])`,
      [conversationId, msgs.map((m) => m.id)],
    );
    const byId = new Map(have.map((r) => [r.external_id, r]));
    const pageIds = new Set([conv.account, cred.facebookPageId]);
    const candidates: AutoCandidate[] = msgs.map((m) => {
      const row = byId.get(m.id);
      return {
        id: m.id, at: m.at, text: m.text, fromPage: m.fromId !== null && pageIds.has(m.fromId), own: !!row && (row.sender === 'bot' || row.staff_user_id !== null),
        unpushed: !row && t - new Date(m.at).getTime() >= UNPUSHED_MIN_AGE_MS,
      };
    });
    // Tin của Page có thể do app hộp thư Meta gửi (đã lưu với mã app đó, hoặc webhook không hề đẩy về): thử mẫu câu đã học và luật lời chào mở đầu
    const metaSent = candidates.filter((c) => {
      if (!c.fromPage || c.own) return false;
      const row = byId.get(c.id);
      return row ? row.sender === 'staff' && row.staff_user_id === null && row.auto === null && isInboxApp(row.app_id) : c.unpushed === true;
    });
    const hashOf = new Map(metaSent.map((c) => [c.id, patternHash(c.text, conv.customer_name)] as const));
    const learned = await learnedHashes(Number(conv.page_id), [...new Set([...hashOf.values()].filter((h): h is string => h !== null))], conversationId);
    for (const c of metaSent) if (learned.has(hashOf.get(c.id) ?? '')) c.learned = true;
    const auto = classifyAuto(candidates);
    for (const c of metaSent) {
      const row = byId.get(c.id);
      if (row && !auto.has(c.id) && (await isOpeningGreeting(conversationId, Number(row.id), c.at))) auto.add(c.id);
    }
    let added = 0;
    let flagged = 0;
    for (const m of msgs) {
      if (!auto.has(m.id)) continue;
      const row = byId.get(m.id);
      if (!row) {
        // Tin còn quá mới: có thể là tin người gửi mà webhook chưa kịp về, để lượt đọc sau
        if (t - new Date(m.at).getTime() < UNPUSHED_MIN_AGE_MS && !isMetaAutoText(m.text)) continue;
        if (await metaAutoRepo.insertAutoMessage(conversationId, { externalId: m.id, text: m.text, at: m.at, attachments: m.attachments })) added++;
      } else if (row.sender === 'staff' && row.staff_user_id === null && row.auto === null) {
        await metaAutoRepo.flagAuto(Number(row.id));
        flagged++;
      }
    }
    if (flagged) {
      await metaAutoRepo.recomputeMarks(conversationId);
      await reconcileLateAuto(conversationId);
    }
    return { added, flagged };
  }

  const logged = (conversationId: number, pass: number): Promise<void> =>
    run(conversationId)
      .then((r) => { if (r.added || r.flagged || r.skipped) deps.log?.('meta-auto-sync', { conv: conversationId, pass, ...r }); })
      .catch((e: unknown) => deps.log?.('meta-auto-sync-error', { conv: conversationId, pass, err: (e as Error).message.slice(0, 200) }));

  /**
   * Hẹn đọc lại một hội thoại hai lượt: sau vài giây (lấy lời chào), rồi thêm một lượt nữa (lấy câu trả lời soạn sẵn về chậm).
   * Đang hẹn rồi thì thôi: khách bấm liền mấy nút vẫn chỉ tốn hai lệnh gọi.
   */
  function request(conversationId: number): void {
    if (pending.has(conversationId)) return;
    const arm = (ms: number, fn: () => void): void => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      pending.set(conversationId, timer);
    };
    arm(deps.delayMs ?? SYNC_DELAY_MS, () => {
      void logged(conversationId, 1);
      arm(deps.followUpMs ?? SYNC_FOLLOW_UP_MS, () => {
        pending.delete(conversationId);
        void logged(conversationId, 2);
      });
    });
  }

  return { run, request, pendingCount: () => pending.size };
}
