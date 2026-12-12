// Cấu hình tích hợp nền tảng thứ ba do Quản trị nhập ở Connect (app Meta, cầu nối Shopee/TikTok/Zalo, app Lark, hub đăng nhập,
// thông tin đơn vị vận hành), lưu bảng settings
// khoá `integration_<nhóm>`; bí mật mã hoá bằng cùng khoá với token Meta. Mỗi nhóm lấy đúng một nguồn: đã lưu trên giao diện thì dùng toàn bộ
// giá trị giao diện, chưa thì biến môi trường như trước. Đọc đồng bộ qua `integ()` từ ảnh chụp trong bộ nhớ; máy chủ và worker nạp lại
// lúc khởi động, sau mỗi lần lưu (tiến trình lưu) và 15 giây một lần (tiến trình còn lại). Không bao giờ trả bí mật ra API hay ghi log.
import { env, type Env } from '../config.js';
import { one, query } from '../db/index.js';
import { decrypt, encrypt } from './crypto.js';

export type IntegrationId = 'meta' | 'threads' | 'shopee' | 'tiktok' | 'zalo' | 'lark' | 'hub' | 'operator';

/** Khoá cấu hình tích hợp: trùng tên biến môi trường tương ứng. */
export type IntegKey =
  | 'META_APP_ID' | 'META_APP_SECRET' | 'META_VERIFY_TOKEN' | 'META_APP2_ID' | 'META_APP2_SECRET' | 'META_WA_APP' | 'META_WA_CONFIG_ID'
  | 'BRIDGE_SHOPEE_URL' | 'BRIDGE_SHOPEE_SECRET' | 'BRIDGE_TIKTOK_URL' | 'BRIDGE_TIKTOK_SECRET'
  | 'BRIDGE_ZALO_URL' | 'BRIDGE_ZALO_SECRET'
  | 'THREADS_APP_ID' | 'THREADS_APP_SECRET'
  | 'LARK_APP_ID' | 'LARK_APP_SECRET' | 'LARK_TENANT_KEY'
  | 'HUB_ORIGIN'
  | 'OPERATOR_NAME' | 'OPERATOR_NAME_EN' | 'OPERATOR_SHORT_NAME' | 'OPERATOR_TAX_CODE' | 'OPERATOR_ADDRESS' | 'OPERATOR_EMAIL' | 'OPERATOR_BRANDS' | 'OPERATOR_META_APPS';

export interface FieldDef {
  key: IntegKey;
  label: string;
  hint?: string;
  placeholder?: string;
  secret?: boolean;
  required?: boolean;
  /** Mã nhận diện (không bí mật) chỉ hiện một phần trên giao diện */
  mask?: boolean;
  kind?: 'text' | 'url' | 'select';
  options?: { value: string; label: string }[];
  pattern?: RegExp;
  patternMsg?: string;
  max?: number;
}

export interface IntegrationDef {
  id: IntegrationId;
  title: string;
  fields: FieldDef[];
}

const DIGITS = /^\d{5,25}$/;
const TOKEN = /^\S{8,256}$/;

export const INTEGRATIONS: Record<IntegrationId, IntegrationDef> = {
  meta: {
    id: 'meta',
    title: 'App Meta (Facebook, Instagram, WhatsApp)',
    fields: [
      { key: 'META_APP_ID', label: 'App ID', required: true, mask: true, pattern: DIGITS, patternMsg: 'App ID là dãy số' },
      { key: 'META_APP_SECRET', label: 'App Secret', secret: true, required: true, pattern: TOKEN, patternMsg: 'App Secret không hợp lệ' },
      { key: 'META_VERIFY_TOKEN', label: 'Mã xác minh webhook (Verify Token)', secret: true, required: true, pattern: TOKEN, patternMsg: 'Mã xác minh từ 8 ký tự, không có dấu cách', hint: 'Chuỗi do bạn tự đặt, nhập giống hệt ở mục Webhooks của app trên Meta.' },
      { key: 'META_APP2_ID', label: 'App ID thứ hai (tuỳ chọn)', mask: true, pattern: DIGITS, patternMsg: 'App ID là dãy số', hint: 'Chỉ dùng khi chạy song song hai app Meta, ví dụ trong thời gian chuyển sang app mới.' },
      { key: 'META_APP2_SECRET', label: 'App Secret của app thứ hai', secret: true, pattern: TOKEN, patternMsg: 'App Secret không hợp lệ' },
      { key: 'META_WA_APP', label: 'App dùng cho WhatsApp', kind: 'select', options: [{ value: 'legacy', label: 'App chính' }, { value: 'new', label: 'App thứ hai' }] },
      { key: 'META_WA_CONFIG_ID', label: 'Configuration ID đăng ký nhúng WhatsApp (tuỳ chọn)', pattern: DIGITS, patternMsg: 'Configuration ID là dãy số', hint: 'Lấy ở Facebook Login for Business → Configurations. Để trống thì tắt nút nối WhatsApp bằng đăng ký nhúng.' },
    ],
  },
  threads: {
    id: 'threads',
    title: 'App Threads (Threads Login)',
    fields: [
      { key: 'THREADS_APP_ID', label: 'Threads App ID', required: true, mask: true, pattern: DIGITS, patternMsg: 'Threads App ID là dãy số', hint: 'Lấy ở trường hợp sử dụng "Truy cập vào API Threads" của app Meta, mục Cài đặt. Khác App ID của app Meta.' },
      { key: 'THREADS_APP_SECRET', label: 'Threads App Secret', secret: true, required: true, pattern: TOKEN, patternMsg: 'Threads App Secret không hợp lệ' },
    ],
  },
  shopee: {
    id: 'shopee',
    title: 'Dịch vụ cầu nối Shopee',
    fields: [
      { key: 'BRIDGE_SHOPEE_URL', label: 'Địa chỉ dịch vụ cầu nối', kind: 'url', required: true, placeholder: 'https://…' },
      { key: 'BRIDGE_SHOPEE_SECRET', label: 'Khoá ký chung', secret: true, required: true, pattern: /^\S{16,256}$/, patternMsg: 'Khoá ký từ 16 ký tự, không có dấu cách', hint: 'Khoá giống hệt khoá đặt ở dịch vụ cầu nối, dùng để ký và kiểm chữ ký hai chiều.' },
    ],
  },
  tiktok: {
    id: 'tiktok',
    title: 'Dịch vụ cầu nối TikTok (TikTok Shop và TikTok Social)',
    fields: [
      { key: 'BRIDGE_TIKTOK_URL', label: 'Địa chỉ dịch vụ cầu nối', kind: 'url', required: true, placeholder: 'https://…' },
      { key: 'BRIDGE_TIKTOK_SECRET', label: 'Khoá ký chung', secret: true, required: true, pattern: /^\S{16,256}$/, patternMsg: 'Khoá ký từ 16 ký tự, không có dấu cách', hint: 'Khoá giống hệt khoá đặt ở dịch vụ cầu nối, dùng để ký và kiểm chữ ký hai chiều.' },
    ],
  },
  zalo: {
    id: 'zalo',
    title: 'Dịch vụ cầu nối Zalo (Zalo OA và Zalo cá nhân)',
    fields: [
      { key: 'BRIDGE_ZALO_URL', label: 'Địa chỉ dịch vụ cầu nối', kind: 'url', required: true, placeholder: 'http://zalo-agent:3397', hint: 'Địa chỉ của dịch vụ cầu nối Zalo trong mạng nội bộ của máy chủ. Cài theo hướng dẫn thì là http://zalo-agent:3397.' },
      { key: 'BRIDGE_ZALO_SECRET', label: 'Khoá ký chung', secret: true, required: true, pattern: /^\S{32,256}$/, patternMsg: 'Khoá ký từ 32 ký tự, không có dấu cách', hint: 'Khoá giống hệt khoá chung đặt khi cài dịch vụ cầu nối (từ 32 ký tự), dùng để ký và kiểm chữ ký hai chiều.' },
    ],
  },
  lark: {
    id: 'lark',
    title: 'App Lark (đăng nhập và cảnh báo)',
    fields: [
      { key: 'LARK_APP_ID', label: 'App ID', required: true, mask: true, pattern: /^cli_[0-9a-zA-Z]{8,40}$/, patternMsg: 'App ID của Lark có dạng cli_…' },
      { key: 'LARK_APP_SECRET', label: 'App Secret', secret: true, required: true, pattern: TOKEN, patternMsg: 'App Secret không hợp lệ' },
      { key: 'LARK_TENANT_KEY', label: 'Tenant key (tuỳ chọn)', pattern: /^\S{4,64}$/, patternMsg: 'Tenant key không có dấu cách', hint: 'Điền để chỉ cho người trong tổ chức Lark này đăng nhập.' },
    ],
  },
  hub: {
    id: 'hub',
    title: 'Hub đăng nhập (tuỳ chọn)',
    fields: [
      { key: 'HUB_ORIGIN', label: 'Địa chỉ hub', kind: 'url', required: true, placeholder: 'https://hub.example.com', hint: 'Hub cấp vé đăng nhập cho nhân viên; botHub lấy khoá kiểm vé ở <địa chỉ hub>/.well-known/hub-keys.json. Không dùng hub thì bỏ trống mục này.' },
    ],
  },
  operator: {
    id: 'operator',
    title: 'Đơn vị vận hành (hiện ở trang chính sách quyền riêng tư và trang xoá dữ liệu)',
    fields: [
      { key: 'OPERATOR_NAME', label: 'Tên pháp nhân', required: true, max: 200, placeholder: 'Công ty TNHH …' },
      { key: 'OPERATOR_NAME_EN', label: 'Tên tiếng Anh (tuỳ chọn)', max: 200 },
      { key: 'OPERATOR_SHORT_NAME', label: 'Tên gọi ngắn (tuỳ chọn)', max: 80, hint: 'Tên ngắn dùng trong câu, ví dụ tên thương hiệu của công ty.' },
      { key: 'OPERATOR_TAX_CODE', label: 'Mã số thuế (tuỳ chọn)', max: 40 },
      { key: 'OPERATOR_ADDRESS', label: 'Địa chỉ (tuỳ chọn)', max: 300 },
      { key: 'OPERATOR_EMAIL', label: 'Email nhận yêu cầu của khách', required: true, max: 200, pattern: /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/, patternMsg: 'Email không hợp lệ', hint: 'Khách gửi yêu cầu xem, sửa, xoá dữ liệu tới địa chỉ này.' },
      { key: 'OPERATOR_BRANDS', label: 'Thương hiệu có gian nối vào (tuỳ chọn)', max: 300, hint: 'Cách nhau bằng dấu phẩy.' },
      { key: 'OPERATOR_META_APPS', label: 'Tên app Meta đang dùng (tuỳ chọn)', max: 300, hint: 'Đúng tên app trên Meta for Developers, cách nhau bằng dấu phẩy.' },
    ],
  },
};

export const INTEGRATION_IDS = Object.keys(INTEGRATIONS) as IntegrationId[];
const settingKey = (id: IntegrationId): string => `integration_${id}`;

/** Cấu hình hiệu lực: biến môi trường, đè bằng các nhóm đã lưu trên giao diện. */
export type IntegEnv = Env;

interface Stored {
  values: Partial<Record<IntegKey, string>>;
  secrets: Partial<Record<IntegKey, string>>;
  saved_at: string;
  saved_by: number | null;
}

function parseStored(v: unknown): Stored | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const obj = (x: unknown): Record<string, string> =>
    x && typeof x === 'object' ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
  return { values: obj(o.values), secrets: obj(o.secrets), saved_at: typeof o.saved_at === 'string' ? o.saved_at : '', saved_by: typeof o.saved_by === 'number' ? o.saved_by : null };
}

/** Giá trị rõ của một nhóm đã lưu (bí mật đã giải mã); giải mã hỏng (khoá máy chủ đổi) thì null để rơi về biến môi trường. */
function plainOf(id: IntegrationId, s: Stored): Partial<Record<IntegKey, string>> | null {
  const out: Partial<Record<IntegKey, string>> = {};
  try {
    for (const f of INTEGRATIONS[id].fields) out[f.key] = f.secret ? (s.secrets[f.key] ? decrypt(s.secrets[f.key]!) : '') : s.values[f.key] ?? '';
  } catch {
    return null;
  }
  return out;
}

let snapshot: Partial<Record<IntegrationId, Partial<Record<IntegKey, string>>>> = {};

/** Nạp lại các nhóm đã lưu trên giao diện vào bộ nhớ (một câu SQL). Lỗi DB thì giữ ảnh chụp cũ. */
export async function refreshIntegrations(): Promise<void> {
  const rows = await query<{ key: string; value: unknown }>("SELECT key, value FROM settings WHERE key LIKE 'integration\\_%'");
  const next: typeof snapshot = {};
  for (const r of rows) {
    const id = r.key.slice('integration_'.length) as IntegrationId;
    if (!INTEGRATIONS[id]) continue;
    const s = parseStored(r.value);
    const plain = s ? plainOf(id, s) : null;
    if (plain) next[id] = plain;
  }
  snapshot = next;
}

/** Máy chủ và worker: nạp ngay rồi 15 giây một lần, để lần lưu ở tiến trình kia có hiệu lực mà không khởi động lại. */
export function startIntegrationRefresh(onError: (e: unknown) => void, everyMs = 15_000): void {
  setInterval(() => void refreshIntegrations().catch(onError), everyMs).unref();
}

/** Chỉ dùng trong test: đặt ảnh chụp trực tiếp. */
export function setIntegrationSnapshotForTest(s: typeof snapshot): void {
  snapshot = s;
}

/** Cấu hình tích hợp đang có hiệu lực, đọc đồng bộ. */
export function integ(): IntegEnv {
  const base: IntegEnv = { ...env() };
  for (const id of INTEGRATION_IDS) {
    const v = snapshot[id];
    if (!v) continue;
    for (const f of INTEGRATIONS[id].fields) {
      const val = v[f.key] ?? '';
      (base as Record<string, unknown>)[f.key] = f.key === 'META_WA_APP' ? (val === 'new' ? 'new' : 'legacy') : val;
    }
  }
  return base;
}

// ---------- Giao diện ----------

export type IntegrationSource = 'ui' | 'env';

export interface FieldView {
  key: IntegKey;
  label: string;
  hint: string | null;
  placeholder: string | null;
  secret: boolean;
  required: boolean;
  kind: 'text' | 'url' | 'select';
  options: { value: string; label: string }[] | null;
  /** Giá trị đang dùng của ô không bí mật (mã nhận diện đã che bớt); ô bí mật luôn null */
  value: string | null;
  has_value: boolean;
}

export interface IntegrationView {
  id: IntegrationId;
  title: string;
  source: IntegrationSource | null;
  configured: boolean;
  env_configured: boolean;
  saved_at: string | null;
  saved_by: string | null;
  fields: FieldView[];
}

/** Che mã nhận diện: 4 ký tự đầu … 2 ký tự cuối. */
export function maskId(v: string): string {
  return v.length <= 8 ? `${v.slice(0, 2)}…` : `${v.slice(0, 4)}…${v.slice(-2)}`;
}

function envValues(id: IntegrationId): Partial<Record<IntegKey, string>> {
  const e = env() as unknown as Record<string, unknown>;
  return Object.fromEntries(INTEGRATIONS[id].fields.map((f) => [f.key, typeof e[f.key] === 'string' ? (e[f.key] as string) : '']));
}

const requiredOk = (id: IntegrationId, v: Partial<Record<IntegKey, string>>): boolean => INTEGRATIONS[id].fields.every((f) => !f.required || Boolean(v[f.key]));

async function readStored(id: IntegrationId): Promise<Stored | null> {
  const r = await one<{ value: unknown }>('SELECT value FROM settings WHERE key=$1', [settingKey(id)]);
  return r ? parseStored(r.value) : null;
}

export async function integrationView(id: IntegrationId): Promise<IntegrationView> {
  const def = INTEGRATIONS[id];
  const s = await readStored(id);
  const ui = s ? plainOf(id, s) : null;
  const fromEnv = envValues(id);
  const envOk = requiredOk(id, fromEnv);
  const source: IntegrationSource | null = ui ? 'ui' : INTEGRATIONS[id].fields.some((f) => fromEnv[f.key]) ? 'env' : null;
  const vals = ui ?? fromEnv;
  const by = ui && s?.saved_by ? await one<{ display_name: string | null; username: string }>('SELECT display_name, username FROM users WHERE id=$1', [s.saved_by]) : null;
  return {
    id,
    title: def.title,
    source,
    configured: requiredOk(id, vals),
    env_configured: envOk,
    saved_at: ui ? s?.saved_at || null : null,
    saved_by: by ? by.display_name || by.username : null,
    fields: def.fields.map((f) => {
      const v = vals[f.key] ?? '';
      return {
        key: f.key,
        label: f.label,
        hint: f.hint ?? null,
        placeholder: f.placeholder ?? null,
        secret: Boolean(f.secret),
        required: Boolean(f.required),
        kind: f.kind ?? 'text',
        options: f.options ?? null,
        value: f.secret || !v ? null : f.mask ? maskId(v) : v,
        has_value: Boolean(v),
      };
    }),
  };
}

export class IntegrationInputError extends Error {}

function checkUrl(v: string): string | null {
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Địa chỉ phải bắt đầu bằng https:// hoặc http://';
    if (u.username || u.password) return 'Địa chỉ không được chứa tên đăng nhập hay mật khẩu';
    return null;
  } catch {
    return 'Địa chỉ không hợp lệ';
  }
}

/**
 * Lưu một nhóm. Ô bí mật để trống = giữ bí mật đã lưu trên giao diện (lần lưu đầu phải nhập đủ, không chép từ biến môi trường).
 * Trả tên các ô đã đổi (không kèm giá trị) để ghi nhật ký.
 */
export async function saveIntegration(id: IntegrationId, input: Record<string, string>, userId: number): Promise<IntegKey[]> {
  const def = INTEGRATIONS[id];
  const known = new Set<string>(def.fields.map((f) => f.key));
  for (const k of Object.keys(input)) if (!known.has(k)) throw new IntegrationInputError(`Trường không hợp lệ: ${k}`);
  const prev = await readStored(id);
  const prevPlain = prev ? plainOf(id, prev) : null;
  const next: Stored = { values: {}, secrets: {}, saved_at: new Date().toISOString(), saved_by: userId };
  const plain: Partial<Record<IntegKey, string>> = {};
  const changed: IntegKey[] = [];
  for (const f of def.fields) {
    let v = (input[f.key] ?? '').trim();
    if (f.secret && !v && prevPlain?.[f.key]) v = prevPlain[f.key]!;
    if (v.length > (f.max ?? 512)) throw new IntegrationInputError(`${f.label} quá dài`);
    if (!v && f.required) throw new IntegrationInputError(`Thiếu ${f.label}`);
    if (v) {
      if (f.kind === 'url') {
        const bad = checkUrl(v);
        if (bad) throw new IntegrationInputError(`${f.label}: ${bad}`);
        v = v.replace(/\/+$/, '');
      }
      if (f.kind === 'select' && !f.options?.some((o) => o.value === v)) throw new IntegrationInputError(`${f.label} không hợp lệ`);
      if (f.pattern && !f.pattern.test(v)) throw new IntegrationInputError(f.patternMsg ?? `${f.label} không hợp lệ`);
    }
    plain[f.key] = v;
    if ((prevPlain?.[f.key] ?? '') !== v) changed.push(f.key);
    if (f.secret) {
      if (v) next.secrets[f.key] = encrypt(v);
    } else if (v) next.values[f.key] = v;
  }
  if (id === 'meta') {
    if (Boolean(plain.META_APP2_ID) !== Boolean(plain.META_APP2_SECRET)) throw new IntegrationInputError('App thứ hai cần đủ App ID và App Secret, hoặc để trống cả hai');
    if (plain.META_APP2_ID && plain.META_APP2_ID === plain.META_APP_ID) throw new IntegrationInputError('App ID thứ hai phải khác app chính');
    if (plain.META_WA_APP === 'new' && !plain.META_APP2_ID) throw new IntegrationInputError('Chọn app thứ hai cho WhatsApp thì phải nhập app thứ hai');
  }
  await query(
    'INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()',
    [settingKey(id), JSON.stringify(next)],
  );
  await refreshIntegrations();
  return changed;
}

/** Xoá cấu hình trên giao diện của một nhóm (sau đó dùng biến môi trường nếu có). true = đã có để xoá. */
export async function deleteIntegration(id: IntegrationId): Promise<boolean> {
  const had = (await query('DELETE FROM settings WHERE key=$1 RETURNING 1', [settingKey(id)])).length > 0;
  await refreshIntegrations();
  return had;
}

/** Địa chỉ của botHub mà quản trị viên khai báo ở trang nhà cung cấp, sinh từ APP_ORIGIN. */
export function integrationEndpoints(): Record<string, string> {
  const origin = env().APP_ORIGIN.replace(/\/$/, '');
  return {
    origin,
    host: new URL(origin).host,
    meta_webhook: `${origin}/hooks/meta`,
    meta_oauth: `${origin}/api/channels/meta/callback`,
    ads_oauth: `${origin}/api/ads-connect/callback`,
    google_oauth: `${origin}/api/channels/google/callback`,
    threads_oauth: `${origin}/api/channels/threads/callback`,
    threads_uninstall: `${origin}/hooks/threads/uninstall`,
    threads_delete: `${origin}/hooks/threads/delete`,
    lark_oauth: `${origin}/api/auth/lark/callback`,
    hook_shopee: `${origin}/hooks/shopee`,
    hook_tiktok_shop: `${origin}/hooks/tiktok_shop`,
    hook_tiktok_comment: `${origin}/hooks/tiktok_comment`,
    hook_zalo_oa: `${origin}/hooks/zalo_oa`,
    hook_zalo_personal: `${origin}/hooks/zalo_personal`,
    privacy: `${origin}/privacy`,
    data_deletion: `${origin}/data-deletion`,
  };
}
