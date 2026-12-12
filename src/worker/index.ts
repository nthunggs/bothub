// Vòng lặp worker: lấy sự kiện từ Postgres, xử lý, nhàn rỗi thì ngủ 1 giây.
// Chạy 1 tiến trình worker (webhook echo của bot dựa vào việc xử lý tuần tự).
import { refreshIntegrations, startIntegrationRefresh } from '../lib/integration-config.js';
import { fileURLToPath } from 'node:url';
import { loadTurnImages } from '../inbox/turn-images.js';
import path from 'node:path';
import { closeDb, getSetting, setSetting } from '../db/index.js';
import { getPriceSource } from '../lib/price-sources/index.js';
import { generateWithFallback } from '../lib/ai-providers/router.js';
import { logger } from './log.js';
import { claimNextEvent, failEvent, finishEvent, repo, requeueStale, skipEvent } from './repo.js';
import { resumeBotAfterMidnight } from './bot-resume.js';
import { runRetention } from './retention.js';
import { runLearning } from './learning.js';
import { startWaitAlertLoop } from './wait-alert.js';
import { startServerWatchLoop } from './server-watch.js';
import { startAdsSyncLoop } from './ads-sync.js';
import { startCloseReasonLoop } from './close-reasons.js';
import { startSapoDailySalesLoop } from './sapo-daily-sales.js';
import { startScoringLoop } from './cs-scoring.js';
import { startPageReviewsLoop } from './page-reviews.js';
import { startGoogleReviewsLoop } from './google-reviews.js';
import { startThreadsLoop } from './threads.js';
import { startBridgeLogoLoop } from './bridge-logos.js';
import { startStaffSapoSyncLoop } from './sapo-staff-sync.js';
import { startUpsellSyncLoop } from './upsell-sync.js';
import { startSapoOrdersSyncLoop, startSocialLinkLoop } from './sapo-orders-sync.js';
import { startBridgeHistorySync } from './bridge-history-sync.js';
import { startPageBackfillLoop } from './page-backfill.js';
import { inboxRepo } from '../inbox/repo.js';
import { loadPromoRows } from '../inbox/promo-pricing.js';
import { forwardCustomerMessage } from '../inbox/lark-forward/forward.js';
import { asInbound, processInboxEvent, type InboxDeps } from '../inbox/responder.js';
import { metaAutoRepo } from '../inbox/meta-auto.js';
import { syncSharedCards } from '../inbox/shared-cards-sync.js';
import { postIgnored } from '../inbox/ignored-posts.js';
import { createAutoSync } from '../channels/meta/auto-sync.js';
import { one } from '../db/index.js';
import { sendToChannel } from '../inbox/send.js';
import { credentialFor, metaProfile } from '../channels/meta/send.js';
import { enqueueCommentRule } from '../inbox/comment-rules.js';
import { autoHideComment, unhideDue } from '../inbox/comment-hide.js';
import { tagOnlyComment } from '../inbox/comment-tags.js';
import { startCommentRuleLoop } from './comment-rule-sender.js';
import { startBroadcastLoop } from './broadcast-sender.js';
import { dbOrderBotStore } from '../inbox/order-bot/store.js';
import { sapoClientFor } from '../inbox/order-bot/index.js';
import { factsSourceOf } from '../inbox/order-bot/facts-source.js';
import { sapoClientOfConnectionId } from '../lib/sapo/connections.js';
import { shopifyFactsSourceOfConnectionId } from '../lib/shopify-connections.js';
import { getProducts } from '../server/bridge-products.js';
import { cardLookupFor } from '../server/card-lookup.js';
import { loadProductOrigins } from '../db/product-origins.js';

const IDLE_MS = 1000;
const ERROR_PAUSE_MS = 2000;
const HOUR_MS = 3_600_000;
/** Nhịp kiểm bình luận đã ẩn tới hạn hiện lại (hạn tính theo ngày nên 10 phút là đủ) */
const UNHIDE_EVERY_MS = 10 * 60_000;

/** Đọc lại hội thoại Messenger/Instagram từ Meta để lấy tin tự động (lời chào, câu trả lời soạn sẵn của quảng cáo) */
const autoSync = createAutoSync({ credentialFor, log: (msg, meta) => logger.info(meta ?? {}, msg) });

export const defaultInboxDeps: InboxDeps = {
  repo,
  inbox: inboxRepo,
  send: sendToChannel,
  runAi: (input) =>
    generateWithFallback(input, { onAttemptCost: (c) => repo.upsertUsage(c.providerId, c.usage, c.costVnd, false) }),
  priceSourceFor: (bot) => getPriceSource(bot),
  promos: loadPromoRows,
  now: () => new Date(),
  log: (msg, meta) => logger.info(meta ?? {}, msg),
  draftTextOf: async (turnId) => (await one<{ draft_text: string | null }>('SELECT draft_text FROM turns WHERE id=$1', [turnId]))?.draft_text ?? null,
  // WhatsApp đã kèm tên khách trong webhook, Graph không tra tên theo số điện thoại
  profile: async (m) => (m.channel === 'meta' && m.platform !== 'whatsapp' && m.customerId ? metaProfile(m.platform, m.account, m.customerId, { credentialFor }) : null),
  commentRules: enqueueCommentRule,
  autoHide: (c, now) => autoHideComment(c, now),
  sharedCards: (a) => syncSharedCards({ id: a.messageRowId, account: a.account, externalId: a.messageId }),
  sharedCardsOf: async (conversationId, externalId) => (await one<{ cards: unknown }>(`SELECT meta->'shared_cards' AS cards FROM messages WHERE conversation_id=$1 AND external_id=$2`, [conversationId, externalId]))?.cards ?? null,
  metaAuto: { ...metaAutoRepo, requestSync: (id) => autoSync.request(id) },
  postIgnored,
  larkForward: (t) => forwardCustomerMessage(t),
  tagOnly: (c) => tagOnlyComment(c),
  // Bot tư vấn và tạo đơn: chỉ chạy ở gian Quản trị đã bật order_bot
  loadImages: (attachments) => loadTurnImages(attachments),
  cardLookup: (m) => cardLookupFor(m.channel, m.platform, m.account),
  orderBot: { store: dbOrderBotStore, sapoFor: (bot) => sapoClientFor(bot), bridgeProducts: (k) => getProducts(k), origins: loadProductOrigins, factsSource: factsSourceOf((bot) => sapoClientFor(bot), (id) => sapoClientOfConnectionId(id), (id) => shopifyFactsSourceOfConnectionId(id)), promos: loadPromoRows },
};

/** Tin hộp thư hỏng hết lượt thử: chuyển hội thoại cho nhân viên. Mọi lỗi đều nuốt (đang ở đường lỗi). */
async function handoffFailedInbox(ev: { pancake_page_id: string; payload: unknown }): Promise<void> {
  const m = asInbound(ev.payload);
  if (!m || m.sender !== 'customer') return;
  await inboxRepo.handoffByExternal(ev.pancake_page_id, m.conversationId, 'bot lỗi khi xử lý tin này, nhân viên trả lời giúp').catch(() => undefined);
}

let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lấy và xử lý một sự kiện. Trả true nếu có việc. Chỉ có đường hộp thư: loại sự kiện khác (còn sót trong hàng chờ) bị đánh dấu bỏ qua kèm lý do. */
export async function tick(inboxDeps: InboxDeps = defaultInboxDeps): Promise<boolean> {
  const ev = await claimNextEvent();
  if (!ev) return false;
  try {
    if (ev.event_type !== 'inbox') {
      await skipEvent(ev.id, `loại sự kiện không còn xử lý: ${ev.event_type}`);
      logger.warn({ event: ev.id, type: ev.event_type }, 'bỏ qua sự kiện loại không còn xử lý');
      return true;
    }
    const res = await processInboxEvent(ev, inboxDeps);
    await finishEvent(ev.id, res.status);
  } catch (e) {
    // Ghi tên lỗi thôi: không ghi payload hay nội dung chat
    const status = await failEvent(ev.id, `${(e as Error).name}: ${(e as Error).message}`);
    logger.warn({ event: ev.id, attempts: ev.attempts, next: status, err: (e as Error).name }, 'xử lý sự kiện lỗi');
    if (status === 'failed' && ev.event_type === 'inbox') await handoffFailedInbox(ev);
    // Lỗi gửi tạm thời đã hẹn giờ thử lại, không cần dừng cả hàng chờ
    if ((e as Error).name !== 'RetryableSendError') await sleep(ERROR_PAUSE_MS);
  }
  return true;
}

const VN_TZ = 'Asia/Ho_Chi_Minh';

/** Ngày, thứ, giờ theo giờ Việt Nam (không phụ thuộc múi giờ máy chủ). */
function vnParts(now: Date): { date: string; weekday: string; hour: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: VN_TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday!, hour: Number(p.hour) };
}

/** Học mỗi thứ Hai từ 06:00 giờ Việt Nam, mỗi tuần một lần. Trả khoá tuần (ngày thứ Hai) nếu đến lượt chạy. */
export function learningDue(now: Date, lastRun: string): string | null {
  const v = vnParts(now);
  if (v.weekday !== 'Mon' || v.hour < 6) return null;
  if (lastRun === v.date) return null;
  // Chặn chạy lại nếu lần trước còn trong vòng 6 ngày (đổi giờ hay sửa tay cũng không chạy hai lần một tuần)
  const last = Date.parse(`${lastRun}T00:00:00Z`);
  if (Number.isFinite(last) && Date.parse(`${v.date}T00:00:00Z`) - last < 6 * 86_400_000) return null;
  return v.date;
}

async function maybeRunLearning(now: Date): Promise<void> {
  const key = learningDue(now, await getSetting<string>('learning_last_run', ''));
  if (!key) return;
  await setSetting('learning_last_run', key); // đặt trước để lỗi giữa chừng không chạy lặp cả ngày
  const added = await runLearning();
  logger.info({ added }, 'học hằng tuần xong');
}

export async function main(): Promise<void> {
  // Cấu hình tích hợp nhập ở Connect (app Meta, cầu nối, app Lark): nạp trước khi xử lý, rồi 15 giây một lần
  const integErr = (e: unknown): void => logger.warn({ err: e instanceof Error ? e.message : String(e) }, 'chưa nạp được cấu hình tích hợp');
  await refreshIntegrations().catch(integErr);
  startIntegrationRefresh(integErr);
  const requeued = await requeueStale();
  if (requeued) logger.warn({ requeued }, 'xếp lại sự kiện kẹt');
  let lastRetention = 0;
  let lastUnhide = 0;
  // Báo Lark chạy vòng riêng, không chen vào việc xử lý tin. Bật/tắt từng loại và nơi nhận đọc từ Cài đặt bot → Cảnh báo Lark ở mỗi lượt
  const stopWaitAlert = startWaitAlertLoop();
  startServerWatchLoop(); // máy chủ botHub không trả lời khoảng 90 giây thì báo Lark
  // Chấm điểm CS chạy khi có người bấm nút, cũng vòng riêng
  const stopScoring = startScoringLoop();
  startPageReviewsLoop(); // timer không giữ tiến trình sống nên không cần dừng riêng
  startGoogleReviewsLoop(); // đánh giá Google: đồng bộ 15 phút/gian và luật số sao (mặc định tắt)
  startThreadsLoop(); // Threads: kéo câu trả lời dưới bài và nhắc tên 10 phút/gian; bot không tự trả lời Threads
  startBridgeLogoLoop(); // gian cầu nối chưa có logo: lấy từ danh sách gian của app nguồn, 6 giờ một lần
  startSocialLinkLoop(); // khách cũ nhắn lần đầu: nối đơn Sapo Social cũ vào hội thoại, mỗi phút
  startSapoOrdersSyncLoop(); // đơn mới từ Sapo → giỏ hàng ở danh sách hội thoại và lịch sử mua, mỗi 15 phút
  startCloseReasonLoop(); // AI chấm lý do không chốt của hội thoại từ quảng cáo: mỗi ngày một lượt sau giờ hết ca (Cài đặt)
  startAdsSyncLoop(); // chỉ số quảng cáo của các tài khoản đã bật ở trang Kết nối → Quảng cáo, mỗi 30 phút
  startSapoDailySalesLoop(); // doanh thu Sapo theo ngày, mọi kênh, cho Dashboard Ads, mỗi 30 phút
  startStaffSapoSyncLoop(); // quyền tạo đơn Sapo của nhân viên đã gắn tài khoản: một lệnh users.json mỗi ngày
  startUpsellSyncLoop(); // gợi ý sau duyệt đơn và CTKM: đọc nguồn Up AOV của từng bot (Bot › Cài đặt bot › Up AOV), 30 phút một lần; cùng nhịp chốt doanh số ghi nhận
  // Shopee không đẩy tin shop gửi đi: hỏi lịch sử để tin nhân viên trả trên app Shopee hiện trong hộp thư
  const stopHistorySync = startBridgeHistorySync();
  // Gian mới thêm (hoặc Quản trị bấm kéo lại): kéo lịch sử 7 ngày về hộp thư như tin cũ, bot không trả lời
  const stopBackfill = startPageBackfillLoop();
  // Bình luận khớp luật: nhắn riêng, trả lời công khai, ẩn (giãn theo gian); gửi tin hàng loạt (giãn theo gian, dừng được)
  const stopCommentRules = startCommentRuleLoop();
  const stopBroadcasts = startBroadcastLoop();

  while (!stopping) {
    try {
      const now = Date.now();
      if (now - lastRetention >= HOUR_MS) {
        lastRetention = now;
        logger.info(await runRetention(), 'dọn dữ liệu quá hạn');
      }
      if (now - lastUnhide >= UNHIDE_EVERY_MS) {
        lastUnhide = now;
        const r = await unhideDue(new Date());
        if (r.shown || r.failed) logger.info(r, 'hiện lại bình luận đã ẩn tới hạn');
      }
      const resumed = await resumeBotAfterMidnight(new Date());
      if (resumed !== null) logger.info({ conversations: resumed }, 'qua 0:00: hội thoại nhân viên còn giữ về bot từ tin tiếp theo của khách');
      await maybeRunLearning(new Date());
      if (!(await tick())) await sleep(IDLE_MS);
    } catch (e) {
      logger.error({ err: (e as Error).message }, 'vòng worker lỗi');
      await sleep(ERROR_PAUSE_MS);
    }
  }
  stopWaitAlert();
  stopHistorySync();
  stopBackfill();
  // Chờ lần gửi đang dở của hai vòng tự động xong (tối đa 20 giây) rồi mới đóng DB: không cắt ngang giữa lúc gọi Meta và ghi kết quả
  await Promise.all([stopCommentRules(), stopBroadcasts()]);
  stopScoring();
  await closeDb();
  logger.info('worker đã dừng');
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  process.on('SIGTERM', () => {
    stopping = true; // xử lý nốt sự kiện đang chạy rồi thoát
  });
  process.on('SIGINT', () => {
    stopping = true;
  });
  main().catch((e) => {
    logger.fatal({ err: (e as Error).message }, 'worker chết');
    process.exit(1);
  });
}
