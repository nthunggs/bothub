// Giao diện HTTP nội bộ của cầu nối (chỉ trong mạng Docker, không công khai). Mọi yêu cầu (trừ /healthz) phải có chữ ký.
//   POST /internal/wa/pair/start            bắt đầu phiên chờ quét mã            → { ok, id }
//   GET  /internal/wa/pair/<id>             trạng thái + mã QR hiện tại
//   POST /internal/wa/pair/<id>/cancel      huỷ phiên chờ quét
//   GET  /internal/wa/status?account=...    trạng thái phiên của một số
//   POST /internal/wa/logout                đăng xuất (gỡ thiết bị liên kết) {account}
//   GET  /internal/wa/media?account=&id=    ảnh, tệp khách gửi hoặc ảnh nhân viên đã gửi (tải và giải mã lúc xem; header x-wa-kind: image|document|video|audio)
//   GET  /internal/wa/avatar?account=&conversation_id=  địa chỉ ảnh đại diện của khách (tối đa một lần hỏi WhatsApp mỗi ngày)
//   POST /internal/wa/history/pull          kéo tin cũ của một người {account, conversation_id, max?, since_ms?, anchor?:{message_id, from_me, at_ms}} → chạy nền
//   GET  /internal/wa/history/status?account=   tiến độ lượt kéo gần nhất
//   GET  /internal/wa/sync-list?account=    danh sách người được đồng bộ + số tin đã bỏ (từ lần khởi động)
//   POST /internal/wa/sync-list             đặt danh sách {account, phones:[…]} (trống = mọi người)
//   POST /internal/bot/reply                botHub nhờ gửi tin (cùng hợp đồng các cầu nối khác)
import http from 'node:http';
import type { WaConfig } from './config.js';
import { ACCOUNT_RE } from './auth-store.js';
import type { Manager } from './manager.js';
import type { MediaVault } from './media-cache.js';
import { parseOutAttachments } from './out-attachments.js';
import { verify } from './security.js';
import { normalizePhone, SYNC_LIST_MAX, type SyncList } from './sync-list.js';

const BODY_MAX = 64_000;
const IDEM_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const PAIR_ID_RE = /^[A-Za-z0-9_-]{8,40}$/;
const IDEM_TTL_MS = 60 * 60_000;

export interface HttpDeps {
  cfg: WaConfig;
  secret: string;
  manager: Manager;
  vault: MediaVault;
  syncList: SyncList;
  log: (event: string, data?: Record<string, unknown>) => void;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_MAX) reject(new Error('too_large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createServer(d: HttpDeps): http.Server {
  // Kết quả gửi đã xong theo khoá idempotency (botHub thử lại cùng khoá thì không gửi lần hai) và lệnh đang gửi
  const done = new Map<string, { at: number; result: unknown }>();
  const inflight = new Map<string, Promise<unknown>>();

  const reply = async (body: Record<string, unknown>): Promise<unknown> => {
    const account = typeof body.account === 'string' ? body.account : '';
    const conversation = typeof body.conversation_id === 'string' ? body.conversation_id : '';
    const text = typeof body.text === 'string' ? body.text : '';
    const key = typeof body.idempotency_key === 'string' ? body.idempotency_key : '';
    const attachments = parseOutAttachments(body.attachments, d.cfg.fileOrigins);
    if (body.source !== 'whatsapp_qr' || !ACCOUNT_RE.test(account) || !conversation || !IDEM_RE.test(key) || !attachments || text.length > 4000 || (!text.trim() && !attachments.length)) {
      return { status: 400, body: { ok: false, error: 'bad_request', retryable: false } };
    }
    if (body.sticker_id !== undefined || body.product_id !== undefined) return { status: 200, body: { ok: false, error: 'channel_not_supported', retryable: false } };
    const conn = d.manager.get(account);
    if (!conn) return { status: 200, body: { ok: false, error: 'account_not_enabled', retryable: false } };
    const idem = `${account}|${key}`;
    const cached = done.get(idem);
    if (cached) return { status: 200, body: cached.result };
    let task = inflight.get(idem);
    if (!task) {
      task = conn.send(conversation, text, attachments).then((r) => {
        const out = r.ok
          ? { ok: true, message_id: r.messageId, ...(r.extraIds.length ? { extra_ids: r.extraIds } : {}), ...(r.attachmentMediaIds.some(Boolean) ? { attachment_media_ids: r.attachmentMediaIds } : {}) }
          : { ok: false, error: r.error, retryable: r.retryable };
        // Nhớ kết quả đã gửi hoặc không rõ đã gửi chưa; lỗi chắc chắn chưa gửi thì cho thử lại cùng khoá
        if (r.ok || r.unknownOutcome) done.set(idem, { at: Date.now(), result: out });
        d.log('reply', { account, result: r.ok ? 'ok' : r.error });
        return out;
      }).finally(() => inflight.delete(idem));
      inflight.set(idem, task);
    }
    return { status: 200, body: await task };
  };

  const timer = setInterval(() => {
    for (const [k, v] of done) if (Date.now() - v.at > IDEM_TTL_MS) done.delete(k);
  }, 10 * 60_000);
  timer.unref();

  return http.createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://x');
        const path = url.pathname;
        if (path === '/healthz') return json(res, 200, { ok: true, accounts: d.manager.list().length });
        const isPost = req.method === 'POST';
        if (!isPost && req.method !== 'GET') return json(res, 405, { ok: false, error: 'method_not_allowed' });
        const raw = isPost ? await readBody(req) : '';
        if (!verify(d.secret, req.headers['x-bot-timestamp'] as string | undefined, req.headers['x-bot-signature'] as string | undefined, isPost ? raw : (req.url ?? ''))) {
          return json(res, 401, { ok: false, error: 'unauthorized' });
        }
        let body: Record<string, unknown> = {};
        if (isPost && raw) {
          try {
            body = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            return json(res, 400, { ok: false, error: 'bad_request' });
          }
        }

        if (isPost && path === '/internal/bot/reply') {
          const r = (await reply(body)) as { status: number; body: unknown };
          return json(res, r.status, r.body);
        }
        if (isPost && path === '/internal/wa/pair/start') {
          const r = await d.manager.startPairing();
          return json(res, 200, 'error' in r ? { ok: false, error: r.error } : { ok: true, id: r.id });
        }
        const pair = /^\/internal\/wa\/pair\/([A-Za-z0-9_-]+)(\/cancel)?$/.exec(path);
        if (pair && PAIR_ID_RE.test(pair[1]!)) {
          if (pair[2] && isPost) return json(res, 200, { ok: d.manager.cancelPairing(pair[1]!) });
          if (!pair[2] && !isPost) {
            const st = d.manager.pairingStatus(pair[1]!);
            return st ? json(res, 200, { ok: true, ...st }) : json(res, 404, { ok: false, error: 'not_found' });
          }
        }
        if (!isPost && path === '/internal/wa/status') {
          const account = url.searchParams.get('account') ?? '';
          if (!ACCOUNT_RE.test(account)) return json(res, 400, { ok: false, error: 'bad_request' });
          const s = d.manager.status(account);
          return json(res, 200, { ok: true, state: s.state, since_ms: s.sinceMs });
        }
        if (isPost && path === '/internal/wa/logout') {
          const account = typeof body.account === 'string' ? body.account : '';
          if (!ACCOUNT_RE.test(account)) return json(res, 400, { ok: false, error: 'bad_request' });
          const ok = await d.manager.logout(account);
          d.log('logout', { account, ok });
          return json(res, 200, { ok });
        }
        if (!isPost && path === '/internal/wa/media') {
          const account = url.searchParams.get('account') ?? '';
          const id = url.searchParams.get('id') ?? '';
          if (!ACCOUNT_RE.test(account)) return json(res, 400, { ok: false, error: 'bad_request' });
          const conn = d.manager.get(account);
          const img = await d.vault.fetch(account, id, (mid, ref) => {
            if (!conn) throw new Error('account_not_enabled');
            return conn.downloadRef(mid, ref);
          });
          if (!img.ok) return json(res, img.reason === 'not_found' ? 404 : 502, { ok: false, error: img.reason });
          res.writeHead(200, { 'content-type': img.mime, 'content-length': img.bytes.length, 'cache-control': 'no-store', 'x-wa-kind': img.kind });
          return void res.end(img.bytes);
        }
        if (!isPost && path === '/internal/wa/avatar') {
          const account = url.searchParams.get('account') ?? '';
          const conversation = url.searchParams.get('conversation_id') ?? '';
          if (!ACCOUNT_RE.test(account) || !conversation) return json(res, 400, { ok: false, error: 'bad_request' });
          const conn = d.manager.get(account);
          if (!conn) return json(res, 200, { ok: false, error: 'account_not_enabled' });
          return json(res, 200, { ok: true, url: await conn.avatarFor(conversation) });
        }
        if (isPost && path === '/internal/wa/history/pull') {
          const account = typeof body.account === 'string' ? body.account : '';
          const conversation = typeof body.conversation_id === 'string' ? body.conversation_id : '';
          const a = body.anchor as Record<string, unknown> | undefined;
          const anchor = a && typeof a.message_id === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(a.message_id) && typeof a.from_me === 'boolean' && typeof a.at_ms === 'number' && a.at_ms > 0
            ? { id: a.message_id, fromMe: a.from_me, tsMs: Math.floor(a.at_ms) }
            : null;
          const max = typeof body.max === 'number' && Number.isInteger(body.max) && body.max > 0 ? body.max : undefined;
          const since = typeof body.since_ms === 'number' && body.since_ms > 0 ? Math.floor(body.since_ms) : null;
          if (!ACCOUNT_RE.test(account) || !conversation || (a !== undefined && !anchor)) return json(res, 400, { ok: false, error: 'bad_request' });
          const conn = d.manager.get(account);
          if (!conn) return json(res, 200, { ok: false, error: 'account_not_enabled' });
          const r = conn.startPull(conversation, anchor, max, since);
          d.log('history_pull_requested', { account, result: r.ok ? 'ok' : r.error });
          return json(res, 200, r);
        }
        if (!isPost && path === '/internal/wa/history/status') {
          const account = url.searchParams.get('account') ?? '';
          if (!ACCOUNT_RE.test(account)) return json(res, 400, { ok: false, error: 'bad_request' });
          const conn = d.manager.get(account);
          return conn ? json(res, 200, { ok: true, ...conn.pullStatus() }) : json(res, 200, { ok: false, error: 'account_not_enabled' });
        }
        if (!isPost && path === '/internal/wa/sync-list') {
          const account = url.searchParams.get('account') ?? '';
          if (!ACCOUNT_RE.test(account)) return json(res, 400, { ok: false, error: 'bad_request' });
          return json(res, 200, { ok: true, phones: d.syncList.phones(account), dropped: d.syncList.droppedCount(account) });
        }
        if (isPost && path === '/internal/wa/sync-list') {
          const account = typeof body.account === 'string' ? body.account : '';
          const phones = Array.isArray(body.phones) ? body.phones : null;
          if (!ACCOUNT_RE.test(account) || !phones || phones.length > SYNC_LIST_MAX || phones.some((p) => typeof p !== 'string' || normalizePhone(p) === null)) {
            return json(res, 400, { ok: false, error: 'bad_request' });
          }
          if (!d.manager.get(account)) return json(res, 200, { ok: false, error: 'account_not_enabled' });
          const count = await d.syncList.set(account, phones as string[]);
          d.log('sync_list_set', { account, count });
          return json(res, 200, { ok: true, count });
        }
        return json(res, 404, { ok: false, error: 'not_found' });
      } catch (e) {
        d.log('route_error', { err: (e as Error).message });
        if (!res.headersSent) json(res, (e as Error).message === 'too_large' ? 413 : 500, { ok: false, error: 'internal_error', retryable: true });
      }
    })();
  });
}
