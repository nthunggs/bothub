// Một kết nối WhatsApp (thiết bị liên kết) bằng Baileys: hoặc đang chờ quét mã (chưa có tài khoản), hoặc phiên của một số đã liên kết.
// Tự nối lại khi rớt (giãn cách tăng dần, có ngẫu nhiên), dừng khi bị đăng xuất. Không ghi nội dung tin, số điện thoại hay khoá ra log.
import makeWASocket, { Browsers, DisconnectReason, downloadMediaMessage, jidDecode, proto } from 'baileys';
import type { WAMessage, WASocket } from 'baileys';
import pino from 'pino';
import type { AuthHandle } from './auth-store.js';
import { mapMessage, jidOfConversation, type InboundEvent } from './message-map.js';
import { messageFromRef, refFromMessage, type MediaRef, type MediaVault } from './media-cache.js';
import type { AvatarLookup } from './avatar.js';
import { downloadAttachment, IMAGE_MIMES, type OutAttachment } from './out-attachments.js';
import { SendLimiter } from './send-limiter.js';
import { HistoryPuller, type Anchor, type PullOptions, type PullStatus } from './history-pull.js';
import type { SyncList } from './sync-list.js';
import { phoneOfConversation } from './sync-list.js';

export type ConnState = 'qr' | 'connecting' | 'open' | 'reconnecting' | 'relink' | 'closed';

export interface ConnDeps {
  /** Tham chiếu ảnh (tải khi có người xem) */
  vault: MediaVault;
  /** Ảnh đại diện khách, tối đa một lần hỏi mỗi ngày cho mỗi khách */
  avatars: AvatarLookup;
  botUrl: string;
  /** Đẩy sự kiện về botHub */
  emit: (payload: unknown) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  /** Phiên chờ quét đã đăng nhập xong: trả true nếu nhận (gắn vào tài khoản) */
  onPaired?: (conn: Conn, account: string, phone: string, name: string | null) => Promise<void>;
  /** Phiên của tài khoản bị đăng xuất hoặc thay thế: xoá khỏi danh sách */
  onRelink?: (conn: Conn) => void;
  makeSocket?: typeof makeWASocket;
  limiter?: SendLimiter;
  random?: () => number;
  /** Danh sách người được đồng bộ (không có = mọi người) */
  syncList?: SyncList;
  /** Trần số tin cho một lượt kéo tin cũ */
  historyMax?: number;
  pull?: Partial<PullOptions>;
}

const SENT_ID_TTL_MS = 10 * 60_000;
/** Hỏi ảnh đại diện quá lâu thì bỏ qua, không làm chậm việc báo tin về botHub */
const AVATAR_WAIT_MS = 6000;
const BACKOFF_BASE_MS = 3000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** Rớt liên tục quá số lần này thì báo botHub "mất kết nối" (khoảng vài phút) */
const NOTIFY_AFTER_ATTEMPTS = 5;
const PAIRING_TIMEOUT_MS = 3 * 60_000;

/** attachmentMediaIds: theo thứ tự tệp của lệnh gửi, mã ảnh để xem lại từ cầu nối (null = tệp không phải ảnh hoặc không lưu được) */
export type SendOutcome = { ok: true; messageId: string; extraIds: string[]; attachmentMediaIds: (string | null)[] } | { ok: false; error: string; retryable: boolean; unknownOutcome?: boolean };

export class Conn {
  state: ConnState = 'connecting';
  /** Mã QR hiện tại (chuỗi để vẽ), chỉ có khi chờ quét */
  qr: string | null = null;
  sinceMs = Date.now();
  readonly limiter: SendLimiter;
  private sock: WASocket | null = null;
  private attempt = 0;
  private timer: NodeJS.Timeout | null = null;
  private pairTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private notifiedDown = false;
  private readonly sentIds = new Map<string, number>();
  private readonly logger = pino({ level: 'silent' });
  private readonly puller: HistoryPuller;

  constructor(private readonly deps: ConnDeps, private readonly auth: AuthHandle, public account: string | null) {
    this.limiter = deps.limiter ?? new SendLimiter();
    this.puller = new HistoryPuller({
      request: (jid, count, anchor) => {
        if (!this.sock) throw new Error('whatsapp_not_connected');
        return this.sock.fetchMessageHistory(count, { remoteJid: jid, fromMe: anchor.fromMe, id: anchor.id }, anchor.tsMs);
      },
      jidsOf: (conv) => this.jidsOf(conv),
      toEvents: (msgs, conv) => this.historyEvents(msgs, conv),
      emit: (events) => { for (let i = 0; i < events.length; i += 50) this.deps.emit({ events: events.slice(i, i + 50) }); },
      log: (event, data) => this.deps.log(event, { account: this.account, ...data }),
    }, deps.pull);
  }

  /** Bắt đầu kéo tin cũ của một người (chạy nền; xem pullStatus). Chỉ người trong danh sách đồng bộ (nếu có danh sách). */
  startPull(conversationId: string, anchor: Anchor | null, max?: number, sinceMs: number | null = null): { ok: true } | { ok: false; error: 'not_connected' | 'busy' | 'rate_limited' | 'not_in_sync_list' | 'bad_request' } {
    if (this.state !== 'open' || !this.sock || !this.account) return { ok: false, error: 'not_connected' };
    if (!jidOfConversation(conversationId)) return { ok: false, error: 'bad_request' };
    if (this.deps.syncList && !this.deps.syncList.allows(this.account, conversationId)) return { ok: false, error: 'not_in_sync_list' };
    const cap = this.deps.historyMax ?? 300;
    return this.puller.start(conversationId, anchor, Math.min(cap, max && max > 0 ? max : cap), sinceMs);
  }

  pullStatus(): PullStatus {
    return this.puller.current();
  }

  /** Cuộc chat của người này có thể mang mã ẩn danh (LID) hoặc số điện thoại: trả cả hai nếu đối chiếu được */
  private async jidsOf(conversationId: string): Promise<string[]> {
    const sock = this.sock;
    const jid = jidOfConversation(conversationId);
    if (!sock || !jid) return [];
    const repo = sock.signalRepository.lidMapping;
    try {
      if (jid.endsWith('@lid')) {
        const pn = await repo.getPNForLID(jid);
        return pn ? [jid, pn] : [jid];
      }
      const lid = await repo.getLIDForPN(jid);
      return lid ? [lid, jid] : [jid];
    } catch {
      return [jid];
    }
  }

  private async historyEvents(msgs: WAMessage[], conversationId: string): Promise<InboundEvent[]> {
    const account = this.account;
    const sock = this.sock;
    if (!account || !sock) return [];
    const out: InboundEvent[] = [];
    const nowSec = Math.floor(Date.now() / 1000);
    for (const msg of msgs) {
      const mapped = await mapMessage(msg, { account, upsertType: 'history', nowSec, pnOf: async (lid) => (await sock.signalRepository.lidMapping.getPNForLID(lid)) ?? null });
      if (!mapped) continue;
      const ev = mapped.event;
      // Cùng một người dù WhatsApp báo bằng số hay mã ẩn danh: dùng đúng mã hội thoại đã yêu cầu
      ev.conversation_id = conversationId;
      ev.meta.customer_id = phoneOfConversation(conversationId);
      if (mapped.wantsMedia && !(await this.keepMediaRef(msg, account, ev.message_id, ev.created_at * 1000))) {
        const lost = mapped.wantsImage ? 'ảnh chưa tải được' : 'tệp chưa tải được';
        ev.attachments = [];
        ev.text = ev.text ? `${ev.text} [${lost}]` : `[${lost[0]!.toUpperCase()}${lost.slice(1)}]`;
      }
      out.push(ev);
    }
    return out;
  }

  /** Số điện thoại (chỉ chữ số) của tài khoản đang đăng nhập */
  phone(): string | null {
    return this.account ? this.account.slice(3) : null;
  }

  start(): void {
    this.stopped = false;
    if (!this.account) {
      this.pairTimer = setTimeout(() => {
        if (this.state !== 'open') {
          this.deps.log('pairing_timeout');
          this.setState('closed');
          this.stop();
        }
      }, PAIRING_TIMEOUT_MS);
      this.pairTimer.unref();
    }
    this.connect();
  }

  private setState(s: ConnState): void {
    if (this.state !== s) this.sinceMs = Date.now();
    this.state = s;
    if (s !== 'qr') this.qr = null;
  }

  private connect(): void {
    if (this.stopped) return;
    const make = this.deps.makeSocket ?? makeWASocket;
    const sock = make({
      auth: this.auth.state,
      logger: this.logger,
      browser: Browsers.macOS('Desktop'),
      // Không đồng bộ lịch sử khi liên kết, không báo "đang online" để điện thoại vẫn nhận thông báo.
      // Chỉ nhận gói lịch sử do chính mình hỏi (on-demand, kéo tin cũ của một người)
      syncFullHistory: false,
      shouldSyncHistoryMessage: (h) => h.syncType === proto.HistorySync.HistorySyncType.ON_DEMAND,
      markOnlineOnConnect: false,
      generateHighQualityLinkPreview: false,
      getMessage: async () => undefined,
    });
    this.sock = sock;
    sock.ev.on('creds.update', () => this.auth.saveCreds());
    sock.ev.on('connection.update', (u) => {
      if (this.sock !== sock) return;
      if (u.qr && !this.account) {
        this.qr = u.qr;
        this.setState('qr');
      }
      if (u.connection === 'open') void this.onOpen(sock);
      if (u.connection === 'close') this.onClose(u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined);
    });
    sock.ev.on('messaging-history.set', (e) => {
      if (this.sock !== sock) return;
      this.puller.feed(e.messages);
    });
    sock.ev.on('messages.upsert', (e) => {
      if (this.sock !== sock) return;
      void this.onMessages(sock, e.messages, e.type === 'notify' ? 'notify' : 'append').catch(() => this.deps.log('message_failed'));
    });
  }

  private async onOpen(sock: WASocket): Promise<void> {
    this.attempt = 0;
    const me = sock.user?.id;
    const digits = me ? jidDecode(me)?.user : undefined;
    if (!this.account) {
      if (!digits || !/^\d{5,20}$/.test(digits)) {
        this.deps.log('pairing_no_identity');
        this.stop();
        return;
      }
      const account = `wa_${digits}`;
      if (this.pairTimer) clearTimeout(this.pairTimer);
      this.account = account;
      this.setState('open');
      try {
        await this.deps.onPaired?.(this, account, digits, sock.user?.name ?? null);
      } catch {
        this.deps.log('pairing_save_failed');
        this.stop();
      }
      return;
    }
    this.setState('open');
    if (this.notifiedDown) this.notify('connected');
    this.notifiedDown = false;
    this.deps.log('open', { account: this.account });
  }

  private onClose(err: { output?: { statusCode?: number } } | undefined): void {
    if (this.stopped) return;
    const code = err?.output?.statusCode;
    if (code === DisconnectReason.loggedOut || code === DisconnectReason.connectionReplaced) {
      this.deps.log('relink_needed', { account: this.account, code });
      this.setState('relink');
      this.stop();
      if (this.account) this.notify('relink');
      this.deps.onRelink?.(this);
      return;
    }
    // Chưa đăng nhập xong (đang chờ quét): sau khi quét WhatsApp đóng kết nối một lần (515) để ta nối lại bằng khoá mới; lỗi khác là hết hạn
    if (!this.account) {
      if (code === DisconnectReason.restartRequired) {
        this.dropSocket();
        this.connect();
        return;
      }
      this.deps.log('pairing_closed', { code });
      this.setState('closed');
      this.stop();
      return;
    }
    if (code === DisconnectReason.restartRequired) {
      this.dropSocket();
      this.connect();
      return;
    }
    this.attempt += 1;
    this.setState('reconnecting');
    if (this.attempt === NOTIFY_AFTER_ATTEMPTS) {
      this.notifiedDown = true;
      this.notify('disconnected');
    }
    const rnd = this.deps.random ?? Math.random;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(this.attempt - 1, 10)) * (0.8 + rnd() * 0.4);
    this.deps.log('reconnect_scheduled', { account: this.account, attempt: this.attempt, delayMs: Math.round(delay) });
    this.dropSocket();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
    this.timer.unref();
  }

  private notify(state: 'connected' | 'disconnected' | 'relink'): void {
    if (this.account) this.deps.emit({ status: { account: this.account, state } });
  }

  private dropSocket(): void {
    const s = this.sock;
    this.sock = null;
    try {
      s?.end(undefined);
    } catch {
      /* đã đóng */
    }
  }

  flushAuth(): Promise<void> {
    return this.auth.flush();
  }

  /** Dừng, không đăng xuất (giữ phiên trên đĩa). */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.pairTimer) clearTimeout(this.pairTimer);
    this.timer = null;
    this.pairTimer = null;
    this.dropSocket();
    if (this.state === 'open' || this.state === 'connecting' || this.state === 'reconnecting' || this.state === 'qr') this.setState('closed');
  }

  /** Đăng xuất khỏi WhatsApp (gỡ thiết bị liên kết) rồi xoá phiên. */
  async logout(): Promise<void> {
    const s = this.sock;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    try {
      await s?.logout();
    } catch {
      /* mất mạng hoặc đã bị gỡ: vẫn xoá phiên phía mình */
    }
    this.dropSocket();
    this.setState('closed');
    await this.auth.destroy();
  }

  private async onMessages(sock: WASocket, messages: WAMessage[], type: 'notify' | 'append'): Promise<void> {
    const account = this.account;
    if (!account) return;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [id, at] of this.sentIds) if (Date.now() - at > SENT_ID_TTL_MS) this.sentIds.delete(id);
    for (const msg of messages) {
      if (msg.key.id && this.sentIds.has(msg.key.id)) continue; // tin chính botHub vừa gửi dội về
      const mapped = await mapMessage(msg, {
        account, upsertType: type, nowSec,
        pnOf: async (lid) => (await sock.signalRepository.lidMapping.getPNForLID(lid)) ?? null,
      });
      if (!mapped) continue;
      // Người ngoài danh sách đồng bộ: bỏ ngay, trước khi tải ảnh, hỏi ảnh đại diện hay báo botHub
      if (this.deps.syncList && !this.deps.syncList.allows(account, mapped.event.conversation_id)) {
        this.deps.syncList.noteDropped(account);
        continue;
      }
      const ev: InboundEvent = mapped.event;
      if (mapped.wantsMedia && !(await this.keepMediaRef(msg, account, ev.message_id, ev.created_at * 1000))) {
        const lost = mapped.wantsImage ? 'ảnh chưa tải được' : 'tệp chưa tải được';
        ev.attachments = [];
        ev.text = ev.text ? `${ev.text} [${lost}]` : `[${lost[0]!.toUpperCase()}${lost.slice(1)}]`;
      }
      if (ev.sender === 'customer') {
        const url = await this.freshAvatar(sock, account, ev.conversation_id);
        if (url) ev.customerAvatar = url;
      }
      this.deps.emit({ events: [ev] });
    }
  }

  /** Ảnh, tệp không tải về ngay: chỉ nhớ tham chiếu (địa chỉ + khoá giải mã, giữ 7 ngày từ giờ của tin), tải khi có người mở xem */
  private async keepMediaRef(msg: WAMessage, account: string, id: string, atMs: number): Promise<boolean> {
    try {
      const r = refFromMessage(msg);
      if (!r) return false;
      return await this.deps.vault.saveRef(account, id, r.ref, atMs);
    } catch {
      return false;
    }
  }

  /** Tải và giải mã ảnh theo tham chiếu; khi địa chỉ hết hạn thì nhờ điện thoại gửi lại (updateMediaMessage). Ném lỗi khi không tải được. */
  async downloadRef(id: string, ref: MediaRef): Promise<Buffer> {
    const sock = this.sock;
    if (this.state !== 'open' || !sock) throw new Error('whatsapp_not_connected');
    return downloadMediaMessage(messageFromRef(id, ref), 'buffer', {}, { logger: this.logger, reuploadRequest: sock.updateMediaMessage });
  }

  /** Ảnh đại diện vừa hỏi WhatsApp lần này (null nếu đã nhớ trong ngày, khách không có ảnh hoặc hỏi lỗi) */
  private async freshAvatar(sock: WASocket, account: string, conversationId: string): Promise<string | null> {
    const jid = jidOfConversation(conversationId);
    if (!jid) return null;
    try {
      const r = await Promise.race([
        this.deps.avatars.lookup(`${account}|${jid}`, () => this.askAvatar(sock, jid)),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), AVATAR_WAIT_MS).unref()),
      ]);
      return r && r.fresh ? r.url : null;
    } catch {
      return null;
    }
  }

  /** Ảnh đại diện hiện tại để botHub làm mới khi địa chỉ cũ hết hạn: dùng kết quả đã nhớ nếu còn trong ngày, không thì hỏi (vẫn tối đa một lần mỗi ngày) */
  async avatarFor(conversationId: string): Promise<string | null> {
    const sock = this.sock;
    const jid = jidOfConversation(conversationId);
    if (!jid || !this.account) return null;
    const key = `${this.account}|${jid}`;
    if (this.state !== 'open' || !sock) return this.deps.avatars.peek(key);
    return (await this.deps.avatars.lookup(key, () => this.askAvatar(sock, jid))).url;
  }

  /** null = khách không có ảnh hoặc tắt riêng tư (nhớ một ngày); lỗi khác ném ra (lỗi tạm, hỏi lại sau ít phút) */
  private async askAvatar(sock: WASocket, jid: string): Promise<string | null> {
    try {
      return (await sock.profilePictureUrl(jid, 'image', 8000)) ?? null;
    } catch (e) {
      const status = (e as { output?: { statusCode?: number }; data?: number }).output?.statusCode ?? (e as { data?: number }).data;
      const msg = String((e as Error).message ?? '');
      if (status === 401 || status === 403 || status === 404 || /item-not-found|not-authorized|forbidden/i.test(msg)) return null;
      throw e;
    }
  }

  /** Gửi chữ và ảnh, tệp. Đã qua bộ giới hạn tốc độ; một lệnh có nhiều phần thì mỗi phần một tin. */
  async send(conversationId: string, text: string, attachments: OutAttachment[]): Promise<SendOutcome> {
    const sock = this.sock;
    if (this.state !== 'open' || !sock) return { ok: false, error: 'whatsapp_not_connected', retryable: true };
    const jid = jidOfConversation(conversationId);
    if (!jid) return { ok: false, error: 'bad_request', retryable: false };
    // Tải trước các tệp: lỗi tải thì không gửi gì
    const files: { att: OutAttachment; bytes: Buffer }[] = [];
    for (const att of attachments) {
      const d = await downloadAttachment(att, this.deps.botUrl);
      if (!d.ok) return { ok: false, error: d.error, retryable: false };
      files.push({ att, bytes: d.bytes });
    }
    /** fileIndex: vị trí tệp trong lệnh gửi (phần chữ riêng không có) */
    const parts: Array<{ run: () => Promise<WAMessage | undefined>; fileIndex?: number }> = [];
    const trimmed = text.trim();
    const first = files[0];
    // Ảnh đầu tiên mang chữ làm chú thích; còn lại gửi chữ riêng trước
    const captionOnFirst = Boolean(trimmed && first && first.att.type === 'image' && IMAGE_MIMES.has(first.att.mime));
    if (trimmed && !captionOnFirst) parts.push({ run: () => sock.sendMessage(jid, { text: trimmed }) });
    files.forEach((f, i) => {
      const caption = i === 0 && captionOnFirst ? trimmed : undefined;
      if (f.att.type === 'image' && IMAGE_MIMES.has(f.att.mime)) parts.push({ fileIndex: i, run: () => sock.sendMessage(jid, { image: f.bytes, mimetype: f.att.mime, ...(caption ? { caption } : {}) }) });
      else parts.push({ fileIndex: i, run: () => sock.sendMessage(jid, { document: f.bytes, mimetype: f.att.mime, fileName: f.att.name }) });
    });
    if (!parts.length) return { ok: false, error: 'bad_request', retryable: false };

    const ids: string[] = [];
    const mediaIds: (string | null)[] = files.map(() => null);
    for (const part of parts) {
      let r;
      try {
        r = await this.limiter.run(part.run);
      } catch {
        // Lỗi giữa chừng: không biết WhatsApp đã nhận chưa
        return ids.length ? { ok: false, error: 'partial_sent', retryable: false } : { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
      }
      if (!r.ok) return ids.length ? { ok: false, error: 'partial_sent', retryable: false } : { ok: false, error: r.error, retryable: false };
      const id = r.value?.key?.id;
      if (!id) return ids.length ? { ok: false, error: 'partial_sent', retryable: false } : { ok: false, error: 'outcome_unknown', retryable: false, unknownOutcome: true };
      this.sentIds.set(id, Date.now());
      ids.push(id);
      // Ảnh đã gửi: nhớ tham chiếu để xem lại từ WhatsApp (botHub xoá bản ảnh trên máy chủ ngay sau khi gửi xong). Không lưu được thì mã để null, botHub giữ bản ảnh.
      if (part.fileIndex !== undefined && files[part.fileIndex]!.att.type === 'image' && r.value) {
        const kept = refFromMessage(r.value);
        if (kept && (await this.deps.vault.saveRef(this.account!, id, kept.ref).catch(() => false))) mediaIds[part.fileIndex] = id;
      }
    }
    return { ok: true, messageId: ids[0]!, extraIds: ids.slice(1), attachmentMediaIds: mediaIds };
  }
}
