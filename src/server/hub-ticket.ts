// Vé đăng nhập từ hub: chuỗi 3 phần kiểu JWS (EdDSA / Ed25519), hạn ngắn, ghi rõ app nhận (aud).
// Cùng định dạng với hub (hub/src/lib/ticket.ts); bot chỉ kiểm, không cấp vé.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { integ } from '../lib/integration-config.js';
import type { Role, UserScope } from './access.js';

const TicketSchema = z.object({
  iss: z.string().min(1).max(255),
  aud: z.string(),
  sub: z.string().min(1).max(100),
  name: z.string().max(200).default(''),
  email: z.string().nullish(),
  scopes: z.array(z.object({ role: z.string(), all: z.boolean(), resources: z.array(z.string()).default([]) })),
  iat: z.number(),
  exp: z.number(),
  jti: z.string().min(8).max(100),
});
export type TicketPayload = z.infer<typeof TicketSchema>;

/** Địa chỉ hub đã cấu hình (Connect → Hub đăng nhập, hoặc biến HUB_ORIGIN), bỏ dấu / cuối; null khi bản cài này không dùng hub. */
export function hubOrigin(): string | null {
  const raw = integ().HUB_ORIGIN.trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? raw : null;
  } catch {
    return null;
  }
}

/** Tên máy của hub: vé phải ghi đúng tên này ở trường iss. */
export function hubHost(): string | null {
  const o = hubOrigin();
  return o ? new URL(o).host : null;
}

/** Kiểm vé: đúng chữ ký, đúng hub cấp, đúng app nhận, còn hạn (cho lệch giờ 30 giây). Sai thì trả null. */
export function verifyTicket(ticket: string, pub: KeyObject, aud: string, nowSec = Math.floor(Date.now() / 1000), iss: string | null = hubHost()): TicketPayload | null {
  const parts = ticket.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as { alg?: string };
    if (header.alg !== 'EdDSA') return null;
    if (!verify(null, Buffer.from(`${h}.${p}`), pub, Buffer.from(s, 'base64url'))) return null;
    const parsed = TicketSchema.safeParse(JSON.parse(Buffer.from(p, 'base64url').toString()));
    if (!parsed.success) return null;
    const payload = parsed.data;
    if (!iss || payload.iss !== iss) return null;
    if (payload.aud !== aud) return null;
    if (payload.exp + 30 < nowSec || payload.iat - 30 > nowSec) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Vai hub dùng trong bot. Vai hub khác (kế toán, mua hàng...) không có quyền gì ở bot. */
const HUB_ROLE: Record<string, Role> = {
  cham_soc_khach: 'agent',
  truong_nhom_cs: 'lead',
  quan_ly: 'manager',
  quan_tri: 'admin',
};

/** Đổi phạm vi trong vé sang phạm vi của bot. quản lý và quản trị luôn là mọi gian; vai khác không có gian nào thì bỏ. */
export function mapTicketScopes(scopes: TicketPayload['scopes']): UserScope[] {
  const out: UserScope[] = [];
  for (const s of scopes) {
    const role = HUB_ROLE[s.role];
    if (!role) continue;
    if (role === 'admin' || role === 'manager' || s.all) {
      out.push({ role, all: true, codes: [] });
      continue;
    }
    const codes = [...new Set(s.resources.filter((r) => r.length > 0))];
    if (codes.length) out.push({ role, all: false, codes });
  }
  return out;
}

const RANK: Record<Role, number> = { agent: 1, lead: 2, manager: 3, admin: 4 };

/** Vai cao nhất trong các phạm vi (dùng làm users.role); null nếu không có phạm vi nào. */
export function highestRole(scopes: UserScope[]): Role | null {
  let best: Role | null = null;
  for (const s of scopes) if (best === null || RANK[s.role] > RANK[best]) best = s.role;
  return best;
}

// ---- Khoá công khai của hub ----

export class HubKeysError extends Error {}

type Jwk = { kid?: string; kty?: string; crv?: string; x?: string };
const KEY_TTL_MS = 3_600_000;
/** Tải lại lỗi thì vẫn dùng khoá cũ tối đa 24 giờ kể từ lần tải tốt gần nhất. */
const KEY_STALE_MAX_MS = 24 * 3_600_000;
const KEYS_MAX_BYTES = 64 * 1024;
/** Sau một lần tải, không tải lại sớm hơn mức này dù vé sai: vé giả không được dùng để dội hub. */
const REFETCH_MIN_MS = 30_000;

export class HubKeyStore {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastAttempt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly fetchKeys: () => Promise<Jwk[]>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Nhiều yêu cầu cùng lúc dùng chung một lần tải. */
  private refresh(): Promise<void> {
    this.inflight ??= this.doRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doRefresh(): Promise<void> {
    this.lastAttempt = this.now();
    let list: Jwk[];
    try {
      list = await this.fetchKeys();
    } catch (e) {
      // Hub tạm không tải được: còn khoá tốt trong 24 giờ thì dùng tiếp, không thì báo lỗi
      if (this.keys.size && this.now() - this.fetchedAt <= KEY_STALE_MAX_MS) return;
      throw new HubKeysError(`Không tải được khoá của hub: ${(e as Error).message}`);
    }
    const next = new Map<string, KeyObject>();
    for (const jwk of list) {
      if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || !jwk.x) continue;
      try {
        next.set(jwk.kid ?? '', createPublicKey({ key: jwk as never, format: 'jwk' }));
      } catch {
        // khoá hỏng thì bỏ qua
      }
    }
    if (!next.size) {
      if (this.keys.size && this.now() - this.fetchedAt <= KEY_STALE_MAX_MS) return;
      throw new HubKeysError('Hub không trả khoá hợp lệ');
    }
    this.keys = next;
    this.fetchedAt = this.now();
  }

  /** Các khoá đang dùng được; tải mới khi cache quá 1 giờ. */
  async current(): Promise<Map<string, KeyObject>> {
    if (!this.keys.size || (this.now() - this.fetchedAt > KEY_TTL_MS && this.now() - this.lastAttempt >= REFETCH_MIN_MS)) await this.refresh();
    return this.keys;
  }

  /** Gọi khi kid lạ hoặc chữ ký sai: tải lại một lần nếu lần tải trước đã quá 30 giây. Trả true nếu đã tải mới. */
  async refetchIfAllowed(): Promise<boolean> {
    if (this.now() - Math.max(this.fetchedAt, this.lastAttempt) < REFETCH_MIN_MS) return false;
    const before = this.fetchedAt;
    await this.refresh();
    return this.fetchedAt !== before;
  }

  reset(): void {
    this.keys = new Map();
    this.fetchedAt = 0;
    this.lastAttempt = 0;
  }
}

async function fetchHubKeys(): Promise<Jwk[]> {
  const origin = hubOrigin();
  if (!origin) throw new Error('chưa cấu hình địa chỉ hub');
  const url = `${origin}/.well-known/hub-keys.json`;
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`hub trả mã ${res.status}`);
  // Giới hạn dung lượng: phản hồi bất thường không được làm đầy bộ nhớ
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > KEYS_MAX_BYTES) throw new Error('phản hồi quá lớn');
  const text = await res.text();
  if (text.length > KEYS_MAX_BYTES) throw new Error('phản hồi quá lớn');
  const body = JSON.parse(text) as { keys?: Jwk[] };
  return Array.isArray(body.keys) ? body.keys : [];
}

export const hubKeys = new HubKeyStore(fetchHubKeys);

function kidOf(ticket: string): string {
  try {
    const h = JSON.parse(Buffer.from(ticket.split('.')[0] ?? '', 'base64url').toString()) as { kid?: string };
    return h.kid ?? '';
  } catch {
    return '';
  }
}

/** Kiểm vé với khoá của hub. Vé sai trả null; không tải được khoá thì ném HubKeysError. */
export async function verifyHubTicket(ticket: string, store: HubKeyStore = hubKeys, aud = 'bot'): Promise<TicketPayload | null> {
  const kid = kidOf(ticket);
  const tryOnce = async (): Promise<TicketPayload | null> => {
    const keys = await store.current();
    const key = keys.get(kid);
    return key ? verifyTicket(ticket, key, aud) : null;
  };
  const first = await tryOnce();
  if (first) return first;
  // Kid lạ hoặc chữ ký sai: hub có thể vừa đổi khoá, tải lại một lần
  if (await store.refetchIfAllowed()) return tryOnce();
  return null;
}
