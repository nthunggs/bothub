// Xử lý một tin trong hộp thư: lưu tin, nhường nhân viên, bot soạn nháp hoặc tự gửi qua kênh.
// Gian bật order_bot dùng bot tư vấn và tạo đơn, còn lại dùng lõi quyết định của pipeline (câu mẫu, AI, lưới chặn, luật nền tảng).
import type { ReplyResult } from '../channels/bridge/client.js';
import { checkPlatformRules } from '../worker/platform-rules.js';
import { COMMENT_SILENT_NOTE, decideAnswer, pickChannel, type AiRunner, type ProcessResult } from '../worker/pipeline.js';
import type { BotRow, EventRow, PageRow, Repo, TurnInsert } from '../worker/repo.js';
import { classifyStaffAction } from '../worker/staff-action.js';
import type { PriceSource } from '../lib/price-sources/index.js';
import type { AutoHideOutcome, NewComment } from './comment-hide.js';
import type { TagCheckInput } from './comment-tags.js';
import type { EnqueueResult } from './comment-rules.js';
import { decideOrderAnswer, type OrderDecision } from './order-bot/decide.js';
import { orderToolsContext, type OrderBotEnv } from './order-bot/index.js';
import { isInboxApp, isMetaAutoText, sentByOtherTool } from './meta-auto.js';
import { isBackfill, type InboxRepo } from './repo.js';
import { sendErrorNote, type SendRequest } from './send.js';
import type { InboundMessage } from './types.js';
import { isReactionOnly, NEWER_MESSAGE_NOTE, REACTION_NOTE } from './turn-images.js';
import { cardRefOf, describeCard, renderContextCards, type CardLookup } from './platform-cards.js';
import { isSharedCardLine, storedSharedCards } from './shared-cards.js';
import { cardProductFound, catalogFinder, isCardOnlyMessage, priceSourceFinder, sharedCardAsk } from './shared-card-ask.js';
import { hasTemplateAttachment } from './shared-cards-sync.js';
import type { BackTranslateFn } from '../lib/translate/back-translate.js';
import type { AiImage } from '../lib/ai-providers/types.js';
import { promoFinderOf, type PromoRowsLoader } from './promo-pricing.js';
import { storeOfConfig } from '../server/sapo-links.js';

export interface InboxDeps {
  repo: Pick<Repo, 'loadPage' | 'loadSettings' | 'loadKb' | 'monthCostVnd' | 'insertTurn' | 'claimSend' | 'markSent' | 'abortSend' | 'upsertUsage' | 'hasPriorBotTurn' | 'botMessageCount' | 'touchPage' | 'setStaffAction'>;
  inbox: InboxRepo;
  send: (r: SendRequest) => Promise<ReplyResult>;
  runAi: AiRunner;
  priceSourceFor: (bot: BotRow) => PriceSource | null;
  /** CTKM đã đồng bộ từ Lark Base cho bot tư vấn (đường tra giá cũ); bot tạo đơn dùng orderBot.promos. Không có = báo giá thường */
  promos?: PromoRowsLoader;
  now: () => Date;
  log: (msg: string, meta?: Record<string, unknown>) => void;
  /** Nội dung nháp của một lượt (để học khi nhân viên trả lời trên sàn) */
  draftTextOf?: (turnId: number) => Promise<string | null>;
  /** Tên và ảnh khách từ nền tảng khi tin không kèm (Messenger, Instagram) */
  profile?: (m: InboundMessage) => Promise<{ name: string | null; avatarUrl: string | null } | null>;
  /** Auto inbox theo bài (xếp việc, idempotent theo bình luận); không có thì bỏ qua */
  commentRules?: (pageId: number, conversationId: number, m: InboundMessage, now: Date) => Promise<EnqueueResult>;
  /** Tự ẩn bình luận Facebook, Instagram theo Cài đặt chung hoặc cấu hình của bài; không có thì bỏ qua */
  autoHide?: (c: NewComment, now: Date) => Promise<{ outcome: AutoHideOutcome; error?: string }>;
  /** Tải ảnh trong tin khách để AI xem (tối đa vài ảnh, ảnh lỗi thì bỏ); không có thì bot không đọc ảnh */
  loadImages?: (attachments: InboundMessage['attachments']) => Promise<AiImage[]>;
  /** Tra tên sản phẩm, đơn của thẻ sàn theo gian của tin (Shopee, TikTok Shop); null/không có = không đọc thẻ. Chỉ dùng khi bật "Bot đọc thẻ sản phẩm và thẻ đơn của sàn" */
  cardLookup?: (m: InboundMessage) => CardLookup | null;
  /** Bot tư vấn và tạo đơn: chạy ở gian đã bật order_bot (tin nhắn và bình luận, theo cột Nháp hoặc Tự gửi); không có thì mọi gian chạy bot thường */
  orderBot?: OrderBotEnv;
  /** Đọc bổ sung nội dung thẻ (Graph) cho tin Messenger/Instagram có attachment template mà webhook không kèm payload; lỗi hay quá hạn chờ thì bỏ qua; không có thì bỏ qua */
  sharedCards?: (a: { messageRowId: number; account: string; messageId: string }) => Promise<unknown>;
  /** Thẻ đã lưu của một tin (messages.meta.shared_cards), kể cả phần Graph vừa bổ sung sau khi tin vào; không có thì chỉ dùng thẻ webhook kèm theo. Chỉ dùng khi bật "Bot trả lời khi khách chỉ gửi thẻ sản phẩm" */
  sharedCardsOf?: (conversationId: number, externalId: string) => Promise<unknown>;
  /** Bài viết đã đặt "Bỏ qua bình luận" ở trang Bài viết; không có thì không bài nào bị bỏ qua */
  postIgnored?: (pageId: number, postRef: string) => Promise<boolean>;
  /** Bình luận Facebook chỉ tag bạn bè ở gian bật "bỏ qua bình luận tag bạn bè" (gắn cờ vào tin nếu đúng); không có thì không bỏ qua */
  tagOnly?: (c: TagCheckInput) => Promise<boolean>;
  /** Tin tự động của Meta (lời chào, câu trả lời soạn sẵn của quảng cáo...): nhận diện, không tính là nhân viên trả lời, đọc lại từ Meta; không có thì bỏ qua */
  metaAuto?: MetaAutoDeps;
  /** Chuyển tin khách mới về Lark kèm bản dịch (gian WhatsApp bật "Chuyển tin về Lark và tự dịch"); chạy nền, không bao giờ ném lỗi; không có thì bỏ qua */
  /** Dịch ngược câu của bot bằng ngôn ngữ khác tiếng Việt và tiếng Anh để kiểm cụm cấm; không có thì dùng bộ dịch chung (test thay bằng bản giả) */
  backTranslate?: BackTranslateFn;
  larkForward?: (t: { page: { id: number; name: string; platform: string }; conv: { id: number; customer_name: string | null }; m: InboundMessage; messageRowId?: number | null }) => Promise<unknown>;
}

export interface MetaAutoDeps {
  flagAuto: (messageRowId: number) => Promise<void>;
  isAutoByTiming: (conversationId: number, messageRowId: number, at: string) => Promise<boolean>;
  /** Tin của app hộp thư Meta khớp mẫu câu tự động đã học của Trang, hoặc là lời chào mở đầu lượt hội thoại */
  isAutoByLearning: (a: { pageId: number; conversationId: number; messageRowId: number; at: string; text: string; customerName: string | null }) => Promise<boolean>;
  flagNeighbours: (conversationId: number) => Promise<number>;
  recomputeMarks: (conversationId: number) => Promise<void>;
  releaseAutoTakeover: (conversationId: number) => Promise<boolean>;
  autoSyncWanted: (conversationId: number) => Promise<boolean>;
  /** Hẹn đọc lại hội thoại từ Meta (gộp theo hội thoại, chạy nền) */
  requestSync: (conversationId: number) => void;
}

/** Dòng báo khi bot tự gửi câu trả lời và đã dựng đơn nháp: nhân viên vào duyệt đơn */
export const ORDER_DRAFT_NOTE = 'khách đã đặt hàng qua bot, đơn nháp chờ nhân viên duyệt';

/** Lỗi gửi có thể thử lại (mạng, cầu nối tạm tắt): ném để hàng chờ thử lại cùng khoá idempotency. */
export class RetryableSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableSendError';
  }
}

/** Ảnh khách cần tra lại: chưa từng tra hoặc quá 3 ngày. */
/** Chờ tối đa bao lâu để đọc thẻ từ Graph trước khi bot dựng ngữ cảnh */
const SHARED_CARDS_WAIT_MS = 7_000;

export const AVATAR_TTL_MS = 3 * 86_400_000;
export const avatarStale = (at: Date | string | null | undefined, now: Date): boolean => !at || now.getTime() - new Date(at).getTime() > AVATAR_TTL_MS;

const skipped = (reason: string): ProcessResult => ({ status: 'skipped', route: 'skipped', outcome: 'skipped', reason });
const done = (reason: string): ProcessResult => ({ status: 'done', route: 'skipped', outcome: 'skipped', reason });

/**
 * Tin phía cửa hàng gửi từ lâu mà nền tảng bây giờ mới đẩy về: khi khách cũ nhắn lại, cầu nối sàn (Shopee) gửi kèm các tin cũ của hội thoại.
 * Đó là lịch sử, không phải nhân viên vừa trả lời. Tin nhân viên gửi thật về trong vài phút (đo 7 ngày ở Shopee: 99% dưới 2 giờ),
 * tin cũ thì từ 9 giờ tới hàng tháng, nên lấy mốc 6 giờ.
 */
export const OLD_SHOP_MESSAGE_MS = 6 * 60 * 60 * 1000;
const isOldShopMessage = (at: string, now: Date): boolean => {
  const sent = Date.parse(at);
  return Number.isFinite(sent) && now.getTime() - sent > OLD_SHOP_MESSAGE_MS;
};

export function asInbound(v: unknown): InboundMessage | null {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  if (!o) return null;
  const ok = typeof o.channel === 'string' && typeof o.account === 'string' && typeof o.conversationId === 'string' && typeof o.messageId === 'string'
    && (o.sender === 'customer' || o.sender === 'staff' || o.sender === 'bot') && typeof o.at === 'string' && (o.source === 'inbox' || o.source === 'comment');
  return ok ? (o as unknown as InboundMessage) : null;
}

export async function processInboxEvent(ev: EventRow, deps: InboxDeps): Promise<ProcessResult> {
  const m = asInbound(ev.payload);
  if (!m) return skipped('sự kiện hộp thư không đọc được');
  const page = await deps.repo.loadPage(ev.pancake_page_id);
  if (!page) return skipped('gian chưa thêm vào bot');
  await deps.repo.touchPage(page.id);

  const { conv, inserted, messageId: rowId } = await deps.inbox.ingest(page.id, m);
  if (m.accountLogo) await deps.inbox.setAccountLogo(page.id, m.accountLogo).catch(() => undefined); // logo là phần phụ, lỗi không chặn tin
  if (m.adOnly) return done('khách bấm quảng cáo, đã ghi nguồn (không có tin)');
  // Tin cũ do việc kéo lịch sử nhập về: chỉ lưu và đặt trạng thái hội thoại; không bot, không học, không báo chờ, không chưa đọc.
  // Chạy cả khi tin đã có (lần trước lỗi giữa chừng): đặt trạng thái là idempotent và bỏ qua hội thoại đã có tin thật.
  if (isBackfill(m)) {
    await deps.inbox.applyBackfillState(conv.id);
    return done(inserted ? 'tin lịch sử kéo về, chỉ lưu' : 'tin lịch sử đã có');
  }
  // Tin đã lưu ở lần trước: tin khách thì xử lý tiếp nếu chưa có kết quả cuối (lần trước lỗi giữa chừng), còn lại bỏ
  if (!inserted && (m.sender !== 'customer' || (await deps.inbox.customerMessageHandled(page.id, m.messageId)))) return skipped('tin đã có');
  // Tin cũ đồng bộ từ app điện thoại: đã lưu là đủ, bot không soạn, không đổi trạng thái hội thoại
  if (m.history === true) return done('tin lịch sử đồng bộ, chỉ lưu');
  // Thẻ sản phẩm, thẻ generic mà webhook không kèm nội dung: hỏi Graph trước khi bot dựng ngữ cảnh, chờ tối đa vài giây, lỗi thì bỏ qua (nhãn cũ vẫn hiện)
  if (deps.sharedCards && inserted && rowId !== null && m.channel === 'meta' && m.source === 'inbox' && m.sender !== 'bot' && hasTemplateAttachment(m.attachments) && !m.meta?.shared_cards) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.resolve(deps.sharedCards({ messageRowId: rowId, account: m.account, messageId: m.messageId })).catch(() => undefined),
      new Promise((resolve) => { timer = setTimeout(resolve, SHARED_CARDS_WAIT_MS); }),
    ]).finally(() => clearTimeout(timer));
  }
  // Tin khách mới (không phải lịch sử, không phải tin nhân viên gõ trên điện thoại) ở gian WhatsApp bật chuyển tiếp: báo về Lark ở nền, không làm chậm bot.
  // Chỉ lần đầu tin được lưu (inserted), nên xử lý lại sự kiện không chuyển hai lần.
  if (deps.larkForward && inserted && m.sender === 'customer' && m.source === 'inbox' && (page.platform === 'whatsapp' || page.platform === 'whatsapp_qr')) {
    void Promise.resolve(deps.larkForward({ page: { id: page.id, name: page.name, platform: page.platform }, conv, m, messageRowId: rowId })).catch(() => undefined);
  }
  const convKey = String(conv.id);
  // Bình luận của bài đã đặt "Bỏ qua bình luận" (bài lấy tương tác): chỉ lưu, bot và luật bình luận không xử lý, không vào Chờ nhân viên
  if (deps.postIgnored && inserted && m.source === 'comment' && m.sender === 'customer') {
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const ref = [meta.post_id, meta.video_id, meta.media_id].find((v): v is string => typeof v === 'string' && v !== '');
    if (ref && (await deps.postIgnored(page.id, ref))) return done('bài đã đặt bỏ qua bình luận, chỉ lưu');
  }
  // Bình luận Facebook chỉ tag bạn bè (không kèm ảnh, tệp) ở gian bật bỏ qua: chỉ lưu, không ẩn, không bot, không luật bình luận, không vào Chờ nhân viên.
  // Lỗi khi hỏi Meta không chặn việc xử lý: coi như bình luận thường.
  if (deps.tagOnly && inserted && rowId !== null && m.channel === 'meta' && m.source === 'comment' && m.sender === 'customer' && page.platform === 'facebook' && m.attachments.length === 0) {
    const skip = await deps.tagOnly({ pageId: page.id, account: m.account, commentId: m.messageId, messageRowId: rowId, text: m.text }).catch(() => false);
    if (skip) return done('bình luận chỉ tag bạn bè, chỉ lưu');
  }
  // Messenger, Instagram: tin tự động của Meta không đi qua webhook đầy đủ, và không được tính là nhân viên trả lời
  const metaAuto = deps.metaAuto && m.channel === 'meta' && m.source === 'inbox' && (page.platform === 'facebook' || page.platform === 'instagram') ? deps.metaAuto : null;
  // Khách vừa bấm quảng cáo hoặc hội thoại mới: lát nữa đọc lại hội thoại từ Meta để lấy lời chào và câu trả lời soạn sẵn
  if (metaAuto && inserted && m.sender === 'customer' && (m.ad || (await metaAuto.autoSyncWanted(conv.id)))) metaAuto.requestSync(conv.id);
  // Bình luận mới của khách trên Facebook, Instagram: ẩn nếu khớp cấu hình. Chỉ chạy lần đầu tin được lưu; lỗi Meta không chặn việc xử lý tin.
  if (deps.autoHide && inserted && m.channel === 'meta' && m.source === 'comment' && m.sender === 'customer' && (page.platform === 'facebook' || page.platform === 'instagram')) {
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const postRef = [meta.post_id, meta.video_id, meta.media_id].find((v): v is string => typeof v === 'string' && v !== '') ?? null;
    const r = await deps.autoHide({ pageId: page.id, platform: page.platform, account: m.account, conversationId: conv.id, commentId: m.messageId, text: m.text, postRef }, deps.now())
      .catch((e: unknown) => ({ outcome: 'failed' as const, error: (e as Error).message }));
    if (r.outcome !== 'not_matched') deps.log('comment-auto-hide', { page: page.id, conv: conv.id, outcome: r.outcome, ...(r.error ? { error: r.error } : {}) });
  }
  // Tên và ảnh khách trong cùng một lượt hỏi nền tảng: khi chưa có tên, chưa có ảnh hoặc ảnh quá 3 ngày (địa chỉ ảnh có hạn)
  if (m.sender === 'customer' && m.customerId && deps.profile && ((!conv.customer_name && !m.customerName) || avatarStale(conv.customer_avatar_at, deps.now()))) {
    const p = await deps.profile(m).catch(() => null);
    if (p) {
      await deps.inbox.setCustomerProfile(conv.id, p.name, p.avatarUrl); // tên có sẵn thì giữ nguyên (COALESCE)
      if (p.name && !conv.customer_name && !m.customerName) conv.customer_name = p.name;
    }
  }

  // Tin "bot" mới hoàn toàn (không khớp tin nào hộp thư đã gửi): app Meta dùng chung với app khác (content-agent) → coi như nhân viên
  const sender = m.sender === 'bot' && inserted && m.channel === 'meta' ? 'staff' : m.sender;
  if (sender === 'bot') return done('tin bot đã gửi, xác nhận');
  if (sender === 'staff') {
    // Tin tự động của Meta (đúng mẫu câu của Meta, về trong 3 giây ngay sau tin khách, hoặc đúng mẫu câu tự động đã học của Trang): chỉ lưu và gắn cờ, bot không nhường, không tính là đã trả lời.
    // Tin gửi qua công cụ bên ngoài (Sapo Chat, Pancake) là nhân viên trả lời dù nhanh tới đâu: không xét theo thời điểm.
    if (metaAuto && inserted && rowId !== null && (isMetaAutoText(m.text)
      || (!sentByOtherTool(m.meta?.app_id) && (await metaAuto.isAutoByTiming(conv.id, rowId, m.at)))
      || (isInboxApp(m.meta?.app_id) && (await metaAuto.isAutoByLearning({ pageId: page.id, conversationId: conv.id, messageRowId: rowId, at: m.at, text: m.text, customerName: conv.customer_name }))))) {
      await metaAuto.flagAuto(rowId);
      await metaAuto.flagNeighbours(conv.id);
      await metaAuto.recomputeMarks(conv.id);
      metaAuto.requestSync(conv.id);
      return done('tin tự động của Meta, chỉ lưu');
    }
    // Tin cũ của cửa hàng do nền tảng đẩy về muộn: đã lưu là đủ. Không tính là nhân viên trả lời, nên bot không nhường, nháp không bị ghi là bỏ
    // và hội thoại giữ nguyên trạng thái (trước đây bot chào khách cũ xong thì im vì các tin cũ này).
    if (isOldShopMessage(m.at, deps.now())) return done('tin cũ của cửa hàng do nền tảng đẩy về, chỉ lưu');
    // Nhân viên trả lời ngay trên sàn: học từ nháp (giữ nguyên / sửa / bỏ) rồi nhường
    if (conv.draft_turn_id && m.text) {
      const draft = deps.draftTextOf ? await deps.draftTextOf(conv.draft_turn_id) : null;
      await deps.repo.setStaffAction(conv.draft_turn_id, draft ? classifyStaffAction(draft, m.text) : 'discarded', m.text);
    }
    await deps.inbox.setStatus(conv.id, 'staff', { handoffNote: 'nhân viên đã trả lời trên sàn', noWait: true });
    return done('nhân viên đã nhắn, bot nhường');
  }

  // Hội thoại đã đóng sau khi nhân viên xử lý: khách nhắn lại thì về "Chờ nhân viên", bot không trả lời (kể cả khi bot đang tạm dừng)
  if (conv.status === 'closed' && conv.closed_from === 'staff' && !conv.bot_takes_next) {
    await deps.inbox.reopenByCustomer(conv.id);
    return done('khách nhắn lại hội thoại đã xong: chờ nhân viên');
  }
  // Nick Zalo cá nhân: chốt 02/12 chỉ nhân viên trả lời. Bot không soạn, không gửi; mọi tin khách vào "Chờ nhân viên"
  // (kể cả khi gian đang tắt hay bot tạm dừng), hội thoại đã xong thì mở lại cho nhân viên.
  if (page.platform === 'zalo_personal') {
    if (conv.status === 'closed') await deps.inbox.reopenByCustomer(conv.id, true);
    else if (conv.status !== 'staff') await deps.inbox.setStatus(conv.id, 'staff', { handoffNote: 'Zalo cá nhân: nhân viên trả lời' });
    else await deps.inbox.startWaiting(conv.id);
    return done('Zalo cá nhân: chỉ nhân viên trả lời');
  }

  // Đang giao cho nhân viên mà chưa ai nhận: tin khách mới bắt đầu tính giờ chờ nếu chưa tính
  // Trừ khi gian vừa bật bot (bot_takes_next): tin này của khách thì bot nhận lại, xét ở dưới sau khi biết bot có chạy được không
  const staffHeld = async (): Promise<ProcessResult> => {
    await deps.inbox.startWaiting(conv.id);
    return done('nhân viên đang xử lý hội thoại này');
  };
  // Hội thoại thành "nhân viên đã trả lời trên sàn" chỉ vì lời chào tự động của quảng cáo: trả về bot để tin này đi đường thường
  if (conv.status === 'staff' && !conv.bot_takes_next && metaAuto && (await metaAuto.releaseAutoTakeover(conv.id))) conv.status = 'bot';
  if (conv.status === 'staff' && !conv.bot_takes_next) return staffHeld();

  const settings = await deps.repo.loadSettings();
  // Bình luận Facebook/Instagram thuộc Auto inbox của bài đang bật: xếp việc cho worker gửi, bot AI không trả lời thêm bình luận này.
  // Auto inbox bật riêng theo từng bài và gửi câu soạn sẵn, nên không phụ thuộc công tắc bot của gian, chế độ bình luận hay việc gắn bot.
  // Chỉ dừng khi nút tạm dừng khẩn đang bật.
  if (deps.commentRules && m.source === 'comment' && m.sender === 'customer' && !settings.global_kill) {
    const r = await deps.commentRules(page.id, conv.id, m, deps.now());
    if (r.status === 'queued') {
      deps.log('comment-rule', { page: page.id, conv: conv.id, rule: r.rule.id });
      return done(`bình luận thuộc Auto inbox của bài, đã xếp nhắn riêng`);
    }
    if (r.status === 'already') return skipped('bình luận này đã có luật xử lý');
    // 'repeat' (khách đã được nhắn trên bài này) và 'none': bot xử lý bình luận như khi chưa có luật
  }
  const { source, mode } = pickChannel(page, m.source);
  // Lý do bot không chạy được lúc này (theo thứ tự kiểm cũ); null = bot chạy được
  const blocked = settings.global_kill ? 'nút tạm dừng khẩn đang bật'
    : !page.enabled ? 'page đang tắt'
    : mode === 'off' ? 'chế độ của kênh này đang tắt'
    : !page.bot ? 'gian chưa gắn bot'
    : null;
  // Gian vừa bật bot mà nhân viên còn giữ hội thoại: bot chạy được thì nhận lại từ tin này, không thì nhân viên giữ tiếp
  if (conv.status === 'staff') {
    if (blocked || !page.bot) return staffHeld();
    await deps.inbox.setStatus(conv.id, 'bot');
    conv.status = 'bot';
  }
  // Khách nhắn lại vào hội thoại đã đóng (bot xử lý trước đó): mở lại, kể cả khi bot đang tạm dừng.
  // Bot không chạy được thì mở thành "Chờ nhân viên" để khách không bị bỏ rơi.
  if (conv.status === 'closed') await deps.inbox.reopenByCustomer(conv.id, blocked !== null);
  // Bot không chạy được (gian tắt, chế độ tắt, tạm dừng, chưa gắn bot): hội thoại đang để bot thì chuyển "Chờ nhân viên" để khách không bị bỏ rơi
  else if ((blocked || !page.bot) && conv.status === 'bot') {
    await deps.inbox.setStatus(conv.id, 'staff', { handoffNote: `Bot không trả lời: ${blocked ?? 'gian chưa gắn bot'}` });
  }
  if (blocked || !page.bot) return done(blocked ?? 'gian chưa gắn bot');

  // Lần trước đã soạn và đang gửi dở (lỗi tạm): gửi lại đúng câu cũ, không gọi AI lần nữa
  const idem = `bot:${page.id}:${m.messageId}`;
  const prior = await deps.inbox.outgoingByKey(idem);
  // Gian bật bot tư vấn và tạo đơn: dùng công cụ (sản phẩm, giá, tồn, giỏ, đơn nháp), soạn nháp hoặc tự gửi theo cột của gian
  // như bot thường (chốt 07/12/2026). Bình luận chỉ tra cứu, không giỏ, không đơn (orderToolsContext).
  // Đơn nháp luôn chờ nhân viên duyệt mới thành đơn thật, dù gian để Nháp hay Tự gửi.
  const orderEnv = page.order_bot === true && deps.orderBot ? deps.orderBot : null;
  // Câu trả lời đã tới khách (hoặc có thể đã tới) mà bot vừa dựng hay cập nhật đơn nháp từ tin này: giao hội thoại cho nhân viên duyệt đơn
  // (nổi lên đầu, có dòng báo). Ngoài kết quả công cụ của lượt còn hỏi DB: lần thử AI đầu có thể đã ghi đơn rồi hỏng, lần gửi lại không có kết quả công cụ.
  const handOffDraftOrder = async (builtInTurn: boolean): Promise<void> => {
    if (!orderEnv || m.source !== 'inbox') return;
    const since = Number.isNaN(Date.parse(m.at)) ? deps.now() : new Date(m.at);
    if (builtInTurn || (await deps.inbox.draftOrderTouchedSince(conv.id, since))) await deps.inbox.botHandoff(conv.id, ORDER_DRAFT_NOTE);
  };
  if (prior?.send_status === 'sent' || prior?.send_status === 'unknown') {
    // Lần trước gửi xong rồi dừng giữa chừng (chưa kịp giao nhân viên duyệt đơn nháp): làm nốt
    await handOffDraftOrder(false);
    return skipped('tin này đã gửi');
  }

  const now = deps.now();
  // Công tắc "Bot đọc thẻ sản phẩm và thẻ đơn của sàn" (mặc định tắt): tắt thì hội thoại và tin hiện tại giữ nguyên như trước
  const lookup = settings.read_platform_cards === true && m.source === 'inbox' ? (deps.cardLookup?.(m) ?? null) : null;
  let context = await deps.inbox.context(conv.id, settings.context_messages, { cards: lookup !== null });
  let cardsInContext = false;
  let cardText: string | undefined;
  if (lookup) {
    const r = await renderContextCards(context, lookup);
    context = r.context;
    cardsInContext = r.rendered;
    // Tin hiện tại là thẻ: biết thẻ là gì thì bot trả lời; chưa đọc được tên sản phẩm thì để nhân viên như trước
    const ref = cardRefOf(m.meta, m.text);
    const line = ref ? await describeCard(ref, lookup) : null;
    if (line?.resolved) cardText = line.text;
  }
  // Thẻ Messenger/Instagram (thẻ sản phẩm khách chọn từ danh mục) đã được ngữ cảnh diễn giải thành chữ: dặn AI cách đọc
  cardsInContext = cardsInContext || context.some((c) => isSharedCardLine(c.text));
  const rule = checkPlatformRules({ platform: page.platform, source, lastCustomerAt: new Date(m.at), now, botMessagesInConv: await deps.repo.botMessageCount(page.id, convKey), privateReplyAlreadySent: false });
  const started = Date.now();
  const base = (over: Partial<TurnInsert>): TurnInsert => ({
    page_id: page.id, bot_id: page.bot_id, conversation_id: convKey, message_id: m.messageId, source, customer_name: conv.customer_name ?? m.customerName,
    customer_message: cardText ?? m.text, context_messages: context, route: 'skipped', template_id: null, ai_provider_id: null, ai_raw: null, draft_text: null,
    tools_used: null, guard_result: null, confidence: null, outcome: 'skipped', outcome_reason: null, platform_rule_note: rule.note || null,
    usage: null, cost_vnd: null, latency_ms: null, ...over,
  });
  if (rule.hardBlock) {
    await deps.repo.insertTurn(base({ outcome_reason: rule.note }));
    return done(rule.note);
  }

  // Chỉ nhãn dán hoặc biểu tượng (thả like, cảm ơn bằng sticker): không cần trả lời, cũng không chuyển nhân viên (chốt 07/12/2026)
  if (!prior && isReactionOnly(m)) {
    await deps.repo.insertTurn(base({ outcome_reason: REACTION_NOTE }));
    return done(REACTION_NOTE);
  }

  // Công tắc "Bot trả lời khi khách chỉ gửi thẻ sản phẩm" (mặc định tắt; tắt thì tin chỉ có thẻ chuyển nhân viên như trước):
  // tin Messenger/Instagram chỉ có thẻ sản phẩm có tên và tra ra được trong danh mục của gian thì bot coi như khách vừa hỏi về sản phẩm đó.
  // Thẻ không tên, thẻ generic, tra không ra: không đổi gì, bộ quyết định chuyển nhân viên như trước.
  let cardAskNote: string | undefined;
  if (!prior && settings.read_shared_product_cards === true && m.source === 'inbox' && m.channel === 'meta' && (page.platform === 'facebook' || page.platform === 'instagram') && isCardOnlyMessage(m)) {
    const stored = m.meta?.shared_cards ?? (await deps.sharedCardsOf?.(conv.id, m.messageId).catch(() => null));
    const ask = sharedCardAsk(storedSharedCards(stored));
    if (ask) {
      const finder = orderEnv ? catalogFinder(orderToolsContext(orderEnv, page, conv.id, m.account, source, null).catalog) : priceSourceFinder(deps.priceSourceFor(page.bot));
      if (await cardProductFound(ask.first, finder)) {
        cardText = ask.line;
        cardAskNote = ask.note;
      }
    }
  }

  let order: OrderDecision | null = null;
  const decide = async (): Promise<Awaited<ReturnType<typeof decideAnswer>>> => {
    const common = {
      kb: await deps.repo.loadKb(page.bot!.id), context, customerText: m.text, pageName: page.name, platform: page.platform, source, now,
      isFirstBotMessage: !(await deps.repo.hasPriorBotTurn(page.id, convKey)), customerName: conv.customer_name ?? m.customerName,
      budgetExceeded: (await deps.repo.monthCostVnd()) >= settings.ai_budget_vnd, runAi: deps.runAi,
      // Ảnh khách gửi trong tin này: tải về cho AI xem (khách chụp hộp sản phẩm rồi hỏi)
      images: deps.loadImages ? await deps.loadImages(m.attachments) : [],
      ...(cardText ? { cardText } : {}), cardNote: cardsInContext, ...(cardAskNote ? { cardAskNote } : {}),
      replyInCustomerLanguage: settings.bot_reply_in_customer_language === true,
      ...(deps.backTranslate ? { backTranslate: deps.backTranslate } : {}),
    };
    if (orderEnv) {
      // Thành phần, hướng dẫn sử dụng: bot chỉ dùng khi Quản trị đã bật ở Cài đặt bot
      const pf = settings.product_facts;
      const facts = pf?.bot_enabled && orderEnv.factsSource ? await orderEnv.factsSource(page.bot, pf.sapo_connection_id, pf.shopify_connection_id) : null;
      return (order = await decideOrderAnswer({ ...common, tools: orderToolsContext(orderEnv, page, conv.id, m.account, source, facts) }));
    }
    return decideAnswer({ ...common, priceSource: deps.priceSourceFor(page.bot!), promos: promoFinderOf(deps.promos, page.bot, page.platform, [page.name, storeOfConfig(page.bot?.price_config_enc)]), recentOrders: [] });
  };
  const decision = prior ? resendDecision(prior.text) : await decide();
  const ai = decision.ai;
  if (ai) await deps.repo.upsertUsage(ai.provider.id, ai.usage, ai.costVnd);
  const decided = (outcome: TurnInsert['outcome'], reason: string | null): TurnInsert => base({
    route: decision.route, template_id: decision.templateId, ai_provider_id: ai?.provider.id ?? null, ai_raw: ai?.raw ?? null, draft_text: decision.replyText,
    tools_used: decision.toolsUsed, guard_result: decision.guard, confidence: decision.confidence, outcome, outcome_reason: reason,
    usage: ai?.usage ?? null, cost_vnd: ai?.costVnd ?? null, latency_ms: Date.now() - started,
    tool_calls: order ? (order as OrderDecision).toolCalls : decision.toolsUsed.length,
    ...(decision.draftVi != null ? { draft_vi: decision.draftVi } : {}),
  });
  const result = (outcome: TurnInsert['outcome'], reason: string | null): ProcessResult => {
    deps.log('inbox-turn', { page: page.id, conv: conv.id, route: decision.route, outcome });
    return { status: 'done', route: decision.route, outcome, reason: reason ?? undefined };
  };

  const text = decision.replyText;
  // Bình luận công khai không hỏi gì (cảm thán, đùa, tag bạn): bot im lặng, không soạn nháp, không chuyển nhân viên
  if (source === 'comment' && text !== null && !text.trim()) {
    await deps.repo.insertTurn(decided('skipped', COMMENT_SILENT_NOTE));
    return done(COMMENT_SILENT_NOTE);
  }
  // Việc nhân viên cần kiểm của bot tạo đơn: giá trong nháp không khớp công cụ, bot nêu giá món đã hết hàng mà không báo hết,
  // khách bổ sung thông tin sau khi nhân viên đã sửa đơn nháp
  const od = order as OrderDecision | null;
  const checkNotes = [...(od ? [...od.priceIssues, ...od.stockIssues, ...od.checkNotes] : []), ...(decision.languageNotes ?? [])];
  // Câu có việc cần kiểm, hoặc bot đề xuất gửi thẻ sản phẩm (nhân viên bấm gửi thẻ): giữ nháp cho nhân viên, không tự gửi
  const cardProposed = (od?.proposedCard ?? null) !== null;
  const holdForStaff = checkNotes.length > 0 || cardProposed;
  // Gian Tự gửi mà câu bị giữ vì thẻ sản phẩm: nhân viên không ngồi canh nháp ở gian này nên cũng gắn "Cần kiểm" để chuông báo
  const cardHeld = cardProposed && mode !== 'draft' && rule.allowed;
  const CARD_NOTE = 'bot đề xuất gửi thẻ sản phẩm, nhân viên xem nháp và bấm gửi';
  const flagChecks = async (): Promise<void> => {
    const notes = [...checkNotes, ...(cardHeld ? [CARD_NOTE] : [])];
    if (notes.length) await deps.inbox.flagCheck(conv.id, `Cần kiểm: ${notes.join('; ')}`);
  };
  if (text === null) {
    await flagChecks();
    await deps.repo.insertTurn(decided('handoff', decision.handoffReason));
    await deps.inbox.botHandoff(conv.id, decision.handoffNote ?? decision.handoffReason ?? 'bot chuyển nhân viên');
    return result('handoff', decision.handoffReason);
  }
  if (mode === 'draft' || !rule.allowed || holdForStaff) {
    const turnId = await deps.repo.insertTurn(decided('drafted', rule.allowed ? (decision.handoffReason ?? (cardHeld ? `giữ nháp: ${CARD_NOTE}` : null)) : `chỉ soạn nháp: ${rule.note}`));
    await deps.inbox.setDraft(conv.id, turnId);
    // Giữ nháp, gắn "Cần kiểm" cho nhân viên khi có việc cần kiểm
    await flagChecks();
    return result('drafted', decision.handoffReason);
  }

  // Nhân viên vừa nhận hội thoại trong lúc AI soạn: không gửi chen
  if (!(await deps.inbox.stillBotOwned(conv.id))) {
    await deps.repo.insertTurn(decided('skipped', 'nhân viên đã nhận hội thoại trong lúc bot soạn'));
    return done('nhân viên đã nhận hội thoại');
  }
  // Khách nhắn tiếp trong lúc bot soạn (vd "mình hỏi lọ này" rồi gửi link ngay sau): câu trả lời cho tin cũ đã lỗi thời, bỏ đi;
  // lượt của tin mới hơn sẽ trả lời với đủ ngữ cảnh. Tin mới chỉ là nhãn dán, biểu tượng thì không tính (lượt đó không trả lời).
  if (source === 'inbox' && !prior) {
    const newer = (await deps.inbox.newerCustomerMessages?.(conv.id, m.messageId)) ?? [];
    if (newer.some((x) => !isReactionOnly({ text: x.text ?? '', attachments: x.attachments ?? [], meta: x.meta ?? {} }))) {
      await deps.repo.insertTurn(decided('skipped', NEWER_MESSAGE_NOTE));
      return done('khách nhắn tiếp');
    }
  }
  // Tự gửi đúng một lần: khoá theo gian + tin khách, dùng lại khi thử lại sự kiện
  const turnId = await deps.repo.claimSend(decided('sending', decision.handoffReason));
  if (turnId === null) return skipped('tin này đã gửi hoặc đang gửi');
  const outId = prior?.id ?? (await deps.inbox.insertOutgoing(conv.id, 'bot', text, idem, null));
  if (outId === null) {
    await deps.repo.abortSend(turnId, 'skipped', 'đã có tin gửi cùng khoá');
    return skipped('tin này đã gửi');
  }
  const r = await deps.send({ channel: m.channel, platform: page.platform, account: m.account, conversationExternalId: m.conversationId, replyToMessageId: m.messageId, text, idempotencyKey: idem, sentBy: 'bot' });
  if (r.ok) {
    await deps.inbox.markOutgoing(outId, 'sent', r.messageId, null);
    // Giao nhân viên duyệt đơn nháp trước khi chốt lượt: dừng giữa chừng thì lần thử lại làm nốt (nhánh "tin này đã gửi" ở trên)
    await handOffDraftOrder((od?.draftOrderId ?? null) !== null);
    await deps.repo.markSent(turnId, r.messageId, Date.now() - started);
    return result('sent', decision.handoffReason);
  }
  if (r.unknownOutcome) {
    await deps.inbox.markOutgoing(outId, 'unknown', null, r.error);
    await deps.repo.abortSend(turnId, 'error', 'không rõ đã gửi chưa');
    await deps.inbox.flagCheck(conv.id, sendErrorNote(r.error));
    // Tin có thể đã tới khách: đơn nháp của lượt này vẫn cần nhân viên duyệt
    await handOffDraftOrder((od?.draftOrderId ?? null) !== null);
    return result('error', 'không rõ đã gửi chưa');
  }
  await deps.repo.abortSend(turnId, 'error', `gửi lỗi: ${r.error}`);
  if (r.retryable) throw new RetryableSendError(`gửi qua kênh lỗi: ${r.error}`);
  await deps.inbox.markOutgoing(outId, 'failed', null, r.error);
  await deps.inbox.botHandoff(conv.id, sendErrorNote(r.error));
  return result('handoff', sendErrorNote(r.error));
}

/** Quyết định giả cho lần gửi lại câu đã soạn (không gọi AI). */
function resendDecision(text: string): Awaited<ReturnType<typeof decideAnswer>> {
  return { route: 'ai', replyText: text, handoffReason: null, templateId: null, ai: null, toolsUsed: [], guard: null, confidence: null };
}
