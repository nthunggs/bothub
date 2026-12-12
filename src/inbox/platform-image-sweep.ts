// Ảnh và tệp (pdf, docx, xlsx, pptx, txt, csv) nhân viên gửi chỉ nằm tạm trên máy chủ botHub: mỗi ngày lúc 00:00 (giờ Việt Nam) tệp nào nền tảng đã lưu thì khung chat chuyển sang địa chỉ của nền tảng
// và tệp trên máy chủ được xoá. Chạy ở tiến trình server (worker gắn thư mục tệp chỉ đọc). Gọi tay được (kèm dryRun chỉ đếm), chạy lại không làm gì thêm.
// Chỉ đổi tệp của tin nhân viên đã gửi thành công. Tệp không phải ảnh chỉ đổi ở Messenger (Facebook); Shopee, TikTok Shop giữ nguyên. Giữ nguyên: tin lỗi hoặc không rõ kết quả,
// tệp dùng chung (đợt gửi hàng loạt), tệp mẫu trả lời nhanh, tệp mà nền tảng chưa trả địa chỉ. Không ghi địa chỉ hay tên tệp ra log.
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { credentialFor } from '../channels/meta/send.js';
import { fetchSentImages, type SentImagesResult } from '../channels/bridge/history.js';
import { fetchMessageAttachments, type MessageAttachment, type MessageAttachmentsResult } from '../channels/meta/graph-conversation.js';
import { getSetting, query, setSetting, withTx } from '../db/index.js';
import { dueToday, vnDay } from '../server/close-reasons/runner.js';
import { log } from '../server/logger.js';
import { storedFullPath } from './attachments.js';
import { allowedMediaUrl } from './media.js';

export type ImageSource = 'shopee' | 'tiktok_shop' | 'facebook' | 'zalo_oa';
const SOURCES: ImageSource[] = ['shopee', 'tiktok_shop', 'facebook', 'zalo_oa'];

export const SWEEP_MAX_FILES = 500;
export const SWEEP_GRAPH_GAP_MS = 200;
/** Tin gửi chưa đủ chừng này thì chưa đổi: tin dội về và địa chỉ của nền tảng cần thời gian ổn định */
export const SWEEP_MIN_AGE_MS = 10 * 60_000;
export const SWEEP_LAST_RUN_KEY = 'platform_image_sweep_last_run';

/** Cài đặt lưu từ giao diện (Cài đặt → Cài đặt chung): `{ sources: [...] }` là các nguồn được phép xoá tệp trên máy chủ */
export const SWEEP_SETTING_KEY = 'platform_file_sweep';
export const SWEEP_SOURCES: readonly ImageSource[] = SOURCES;

/** Giá trị mặc định của máy chủ khi chưa ai lưu cài đặt trên giao diện: PLATFORM_IMAGE_SOURCES, cách nhau dấu phẩy (vd. `shopee,facebook`); để trống = không nguồn nào */
export function envImageSources(): ImageSource[] {
  const on = (process.env.PLATFORM_IMAGE_SOURCES ?? '').split(',').map((v) => v.trim());
  return SOURCES.filter((s) => on.includes(s));
}

/**
 * Nguồn được phép xoá tệp trên máy chủ (shopee, tiktok_shop, facebook, zalo_oa). Đã lưu trên giao diện thì theo giao diện, kể cả khi tắt hết;
 * chưa lưu lần nào thì theo PLATFORM_IMAGE_SOURCES. Không nguồn nào bật = việc dọn không xoá gì.
 */
export async function enabledImageSources(): Promise<ImageSource[]> {
  const saved = await getSetting<{ sources?: unknown } | null>(SWEEP_SETTING_KEY, null);
  const list = saved && Array.isArray(saved.sources) ? saved.sources : null;
  return list ? SOURCES.filter((s) => list.includes(s)) : envImageSources();
}

export interface SourceCount {
  converted: number;
  kept: number;
  /** Trong số đã đổi / giữ: số tệp không phải ảnh */
  files: { converted: number; kept: number };
}

export interface SweepReport {
  dryRun: boolean;
  /** Nguồn đang bật (cài đặt trên giao diện, hoặc PLATFORM_IMAGE_SOURCES khi chưa lưu) */
  enabled: ImageSource[];
  /** Tin xét / tệp đổi (chạy xem trước: tệp sẽ đổi) */
  messages: number;
  converted: number;
  /** Số tệp giữ lại theo lý do */
  kept: Record<string, number>;
  /** Theo nguồn: số tệp đổi và số tệp giữ (kèm riêng số tệp không phải ảnh) */
  bySource: Record<string, SourceCount>;
  graphCalls: number;
}

export interface SweepDeps {
  graphAttachments?: (account: string, messageId: string) => Promise<MessageAttachmentsResult>;
  /** Ảnh phía cửa hàng đã gửi trong hội thoại, hỏi qua cầu nối (Zalo OA) */
  sentImages?: (account: string, conversation: string) => Promise<SentImagesResult>;
  removeFile?: (rel: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface Row {
  id: string;
  message_id: string;
  position: number;
  kind: 'image' | 'file';
  mime: string;
  storage_path: string;
  attachments: Element[] | null;
  mid: string | null;
  extra_ids: string[] | null;
  channel_kind: string;
  platform: string;
  account: string;
  /** Mã hội thoại trên nền tảng */
  conv: string;
}

interface Element {
  type?: string;
  file_id?: string;
  url?: string;
  mid?: string;
  n?: number;
  [k: string]: unknown;
}

const sourceOf = (channel: string, platform: string): ImageSource | null =>
  channel === 'shopee' ? 'shopee' : channel === 'tiktok' && platform !== 'tiktok' ? 'tiktok_shop' : channel === 'meta' && platform === 'facebook' ? 'facebook' : channel === 'zalo' && platform === 'zalo_oa' ? 'zalo_oa' : null;

/** Tệp trên đĩa mang đúng mã của dòng (tên `<mã>.<đuôi>`): tệp dùng chung của đợt gửi hàng loạt mang mã khác nên không bao giờ khớp */
const ownFile = (r: Row): boolean => path.basename(r.storage_path).replace(/\.[^.]+$/, '') === r.id;

const defaultRemove = async (rel: string): Promise<void> => {
  await rm(storedFullPath(rel), { force: true });
};

interface Planned { row: Row; url: string; extra?: { mid: string; n: number } }
type Kind = Row['kind'];
interface Hit { url: string | null; mid: string; n: number }

export async function runPlatformImageSweep(opts: { dryRun?: boolean; limit?: number } = {}, deps: SweepDeps = {}): Promise<SweepReport> {
  const dryRun = opts.dryRun ?? false;
  const limit = opts.limit ?? SWEEP_MAX_FILES;
  const enabled = await enabledImageSources();
  const graphAttachments = deps.graphAttachments ?? ((account, mid) => fetchMessageAttachments(account, mid, { credentialFor }));
  const sentImages = deps.sentImages ?? ((account: string, conversation: string) => fetchSentImages('zalo_oa', account, conversation));
  /** Một hội thoại chỉ hỏi cầu nối một lần mỗi lượt, dù có nhiều tin cần đổi */
  const sentCache = new Map<string, Promise<SentImagesResult>>();
  const removeFile = deps.removeFile ?? defaultRemove;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const report: SweepReport = { dryRun, enabled, messages: 0, converted: 0, kept: {}, bySource: {}, graphCalls: 0 };
  const count = (src: string): SourceCount => (report.bySource[src] ??= { converted: 0, kept: 0, files: { converted: 0, kept: 0 } });
  const keep = (src: string, why: string, rows: Row[]): void => {
    if (!rows.length) return;
    const files = rows.filter((r) => r.kind === 'file').length;
    report.kept[why] = (report.kept[why] ?? 0) + rows.length;
    count(src).kept += rows.length;
    count(src).files.kept += files;
  };
  const done = (src: string, rows: Row[]): void => {
    report.converted += rows.length;
    count(src).converted += rows.length;
    count(src).files.converted += rows.filter((r) => r.kind === 'file').length;
  };

  // Chỉ tệp của tin nhân viên (bot) đã gửi xong từ đủ lâu; mới nhất trước để lượt hỏi nền tảng không bị tin lỗi cũ chiếm chỗ
  const rows = await query<Row>(
    `SELECT a.id, a.message_id::text AS message_id, a.position, a.kind, a.mime, a.storage_path, m.attachments, m.external_id AS mid,
            (SELECT array_agg(o.external_id ORDER BY o.created_at, o.external_id) FROM outgoing_message_ids o WHERE o.message_id = m.id) AS extra_ids,
            p.channel_kind, p.platform, p.external_id AS account, c.external_id AS conv
     FROM outgoing_attachments a JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
     WHERE a.kind IN ('image','file') AND m.sender IN ('staff','bot') AND m.send_status = 'sent' AND m.at < $1::timestamptz
     ORDER BY a.message_id DESC, a.position`,
    [new Date(now() - SWEEP_MIN_AGE_MS).toISOString()],
  );
  const byMessage = new Map<string, Row[]>();
  for (const r of rows) byMessage.set(r.message_id, [...(byMessage.get(r.message_id) ?? []), r]);

  let budget = limit;
  for (const [messageId, all] of byMessage) {
    const first = all[0]!;
    const src = sourceOf(first.channel_kind, first.platform);
    if (!src) {
      keep('khac', 'kenh_chua_ho_tro', all);
      continue;
    }
    // Chạy xem trước xét mọi nguồn để Dev thấy số liệu trước khi bật; chạy thật chỉ đụng nguồn đã bật
    if (!dryRun && !enabled.includes(src)) {
      keep(src, 'nguon_chua_bat', all);
      continue;
    }
    // Tệp không phải ảnh chỉ đổi ở Messenger: nguồn khác giữ nguyên
    const group = src === 'facebook' ? all : all.filter((r) => r.kind === 'image');
    keep(src, 'tep_chua_ho_tro_nguon', all.filter((r) => !group.includes(r)));
    if (!group.length) continue;
    if (budget <= 0) {
      keep(src, 'het_han_muc_dem', group);
      continue;
    }
    budget -= group.length;
    report.messages++;
    const atts = first.attachments;
    // Mỗi tệp phải khớp phần tử JSON của tin (đúng mã, đúng loại), và tệp trên đĩa phải mang đúng mã của dòng
    const plan: Planned[] = [];
    const eligible = group.filter((r) => {
      const el = Array.isArray(atts) ? atts[r.position] : undefined;
      if (!el || el.file_id !== r.id || el.type !== r.kind) return (keep(src, 'khong_khop_tin', [r]), false);
      if (!ownFile(r)) return (keep(src, 'tep_dung_chung', [r]), false);
      return true;
    });
    if (!eligible.length) continue;

    if (src === 'facebook') {
      // Đổi cả tin hoặc không đổi gì: thiếu một tệp là giữ hết, đêm sau thử lại
      if (eligible.length !== group.length) {
        keep(src, 'khong_khop_tin', eligible);
        continue;
      }
      const hit = await facebookItems(first, group, graphAttachments, sleep, report);
      const picked = typeof hit === 'string' ? hit : pairPlan(group, atts!, hit);
      if (typeof picked === 'string') {
        keep(src, picked, eligible);
        continue;
      }
      plan.push(...picked);
    } else if (src === 'zalo_oa') {
      // Zalo OA: địa chỉ không có lúc gửi, hỏi lại lịch sử hội thoại theo mã tin. Đổi cả tin hoặc không đổi gì
      if (eligible.length !== group.length) {
        keep(src, 'khong_khop_tin', eligible);
        continue;
      }
      const key = `${first.account}|${first.conv}`;
      if (!sentCache.has(key)) {
        if (report.graphCalls > 0) await sleep(SWEEP_GRAPH_GAP_MS);
        report.graphCalls++;
        sentCache.set(key, sentImages(first.account, first.conv).catch((): SentImagesResult => ({ ok: false, reason: 'bridge_error' })));
      }
      const picked = zaloPlan(first, group, atts!, await sentCache.get(key)!);
      if (typeof picked === 'string') {
        keep(src, picked, eligible);
        continue;
      }
      plan.push(...picked);
    } else {
      // Shopee, TikTok Shop: cầu nối đã ghi địa chỉ lúc gửi; chưa có (cầu nối bản cũ, gửi lỗi một phần) thì giữ tệp
      for (const r of eligible) {
        const u = allowedMediaUrl(atts![r.position]!.url);
        if (u) plan.push({ row: r, url: u.toString() });
        else keep(src, 'chua_co_dia_chi', [r]);
      }
    }
    if (!plan.length) continue;
    const planRows = plan.map((p) => p.row);
    if (dryRun) {
      done(src, planRows);
      continue;
    }
    if (!(await convert(Number(messageId), plan))) {
      keep(src, 'tin_vua_doi', planRows);
      continue;
    }
    for (const p of plan) await removeFile(p.row.storage_path).catch(() => undefined);
    done(src, planRows);
  }
  return report;
}

/** Thứ tự của tệp trong số các tệp cùng loại của tin (đếm theo JSON của tin, kể cả tệp đã đổi từ các đêm trước) */
const rankOf = (atts: Element[], r: Row): number => atts.slice(0, r.position).filter((e) => e?.type === r.kind).length;

/**
 * Hỏi Meta mọi mã tin của tin (mã đầu và các mã sau của lần gửi nhiều tệp). Mỗi loại (ảnh / không phải ảnh) xếp riêng theo thứ tự gửi: giờ tạo tin rồi vị trí trong tin.
 * Trả, theo từng loại cần đổi, danh sách địa chỉ kèm mã tin và vị trí n trong loại đó (xem media-refresh.ts); hoặc lý do giữ lại.
 * Số tệp Meta trả của loại đó phải bằng số phần tử cùng loại trong tin, lệch thì bỏ qua tin (đêm sau thử lại).
 */
async function facebookItems(
  first: Row, group: Row[], graph: NonNullable<SweepDeps['graphAttachments']>, sleep: (ms: number) => Promise<void>, report: SweepReport,
): Promise<Partial<Record<Kind, Hit[]>> | string> {
  const ids = [first.mid, ...(first.extra_ids ?? [])].filter((x): x is string => !!x);
  if (!ids.length) return 'khong_co_ma_tin';
  const found: { mid: string; at: string | null; items: MessageAttachment[] }[] = [];
  for (const mid of ids) {
    if (report.graphCalls > 0) await sleep(SWEEP_GRAPH_GAP_MS);
    report.graphCalls++;
    const res = await graph(first.account, mid);
    if (!res.ok) return res.reason === 'no_credential' ? 'khong_co_quyen_page' : res.reason === 'not_found' ? 'nen_tang_khong_con_tin' : 'loi_hoi_nen_tang';
    if (res.items.length) found.push({ mid, at: res.at, items: res.items });
  }
  const out: Partial<Record<Kind, Hit[]>> = {};
  for (const kind of new Set(group.map((r) => r.kind))) {
    const have = found.filter((f) => f.items.some((i) => i.kind === kind));
    // Thứ tự gửi = thứ tự giờ tạo tin; hai tin cùng loại trùng giờ (Meta chỉ có độ chính xác giây) thì không biết tệp nào là tệp nào
    if (have.length > 1) {
      if (have.some((f) => !f.at)) return 'khong_ro_thu_tu';
      have.sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
      for (let i = 1; i < have.length; i++) if (have[i]!.at === have[i - 1]!.at) return 'khong_ro_thu_tu';
    }
    const hits = have.flatMap((f) => f.items.filter((i) => i.kind === kind).map((i, n): Hit => ({ url: i.url, mid: f.mid, n })));
    const expected = (first.attachments ?? []).filter((e) => e?.type === kind).length;
    if (hits.length !== expected) return kind === 'image' ? 'lech_so_anh' : 'lech_so_tep';
    out[kind] = hits;
  }
  return out;
}

/**
 * Zalo OA gửi mỗi ảnh thành một tin riêng: lấy các tin có ảnh mang đúng mã của lần gửi này trong lịch sử hội thoại, xếp theo giờ Zalo ghi.
 * Tin đã trôi khỏi phần lịch sử cầu nối đọc được, số ảnh lệch, hai tin trùng giây, hay ảnh chưa có địa chỉ hợp lệ: giữ cả tin (trả lý do).
 */
function zaloPlan(first: Row, group: Row[], atts: Element[], res: SentImagesResult): Planned[] | string {
  if (!res.ok) return res.reason === 'not_configured' ? 'cau_noi_chua_cau_hinh' : 'loi_hoi_nen_tang';
  const ids = new Set([first.mid, ...(first.extra_ids ?? [])].filter((x): x is string => !!x));
  if (!ids.size) return 'khong_co_ma_tin';
  const found = res.items.filter((i) => ids.has(i.messageId)).sort((a, b) => a.at - b.at);
  if (!found.length) return 'khong_thay_trong_lich_su';
  for (let i = 1; i < found.length; i++) if (found[i]!.at === found[i - 1]!.at) return 'khong_ro_thu_tu';
  const hits = found.flatMap((f) => f.images.map((url, n): Hit => ({ url, mid: f.messageId, n })));
  if (hits.length !== atts.filter((e) => e?.type === 'image').length) return 'lech_so_anh';
  return pairPlan(group, atts, { image: hits });
}

/** Ghép từng tệp của tin với địa chỉ cùng loại, cùng thứ tự; tệp nào chưa có địa chỉ hợp lệ thì giữ cả tin (trả lý do) */
function pairPlan(group: Row[], atts: Element[], hit: Partial<Record<Kind, Hit[]>>): Planned[] | string {
  const plan: Planned[] = [];
  for (const r of group) {
    const h = hit[r.kind]?.[rankOf(atts, r)];
    if (!h?.url) return 'chua_co_dia_chi';
    const u = allowedMediaUrl(h.url);
    if (!u) return 'dia_chi_khong_hop_le';
    plan.push({ row: r, url: u.toString(), extra: { mid: h.mid, n: h.n } });
  }
  return plan;
}

/** Một giao dịch: bỏ file_id khỏi phần tử, thêm địa chỉ nền tảng, xoá dòng tệp. Tin vừa bị sửa (phần tử không còn đúng mã) thì thôi, trả false. */
async function convert(messageId: number, plan: Planned[]): Promise<boolean> {
  return withTx(async (client) => {
    const cur = await client.query<{ attachments: Element[] | null }>('SELECT attachments FROM messages WHERE id=$1 FOR UPDATE', [messageId]);
    const atts = cur.rows[0]?.attachments;
    if (!Array.isArray(atts)) return false;
    const next = atts.map((e) => ({ ...e }));
    for (const p of plan) {
      const el = next[p.row.position];
      if (!el || el.file_id !== p.row.id) return false;
      delete el.file_id;
      el.url = p.url;
      if (p.extra) {
        el.mid = p.extra.mid;
        el.n = p.extra.n;
      }
    }
    await client.query('UPDATE messages SET attachments=$2::jsonb WHERE id=$1', [messageId, JSON.stringify(next)]);
    await client.query('DELETE FROM outgoing_attachments WHERE id = ANY($1::uuid[])', [plan.map((p) => p.row.id)]);
    return true;
  });
}

/** Lượt hằng ngày: đến lúc (qua 00:00 giờ Việt Nam, hôm nay chưa chạy) và có nguồn bật thì chạy, ghi ngày chạy để khởi động lại không chạy trùng; server tắt lúc nửa đêm thì chạy bù khi lên lại. */
export async function runDailyPlatformImageSweep(deps: SweepDeps = {}): Promise<SweepReport | null> {
  const nowMs = (deps.now ?? Date.now)();
  const last = await getSetting<{ day?: string } | null>(SWEEP_LAST_RUN_KEY, null);
  if (!dueToday(nowMs, { enabled: true, runHour: 0 }, last?.day ?? '')) return null;
  // Chưa bật nguồn nào: vẫn ghi là hôm nay đã qua lượt, để người bật công tắc giữa ngày không bị xoá tệp ngay mà chờ tới 00:00 kế tiếp
  if (!(await enabledImageSources()).length) {
    await setSetting(SWEEP_LAST_RUN_KEY, { day: vnDay(nowMs), skipped: true });
    return null;
  }
  const report = await runPlatformImageSweep({}, deps);
  await setSetting(SWEEP_LAST_RUN_KEY, { day: vnDay(nowMs), at: new Date(nowMs).toISOString(), converted: report.converted, kept: report.kept });
  log.info({ messages: report.messages, converted: report.converted, kept: report.kept, bySource: report.bySource, graphCalls: report.graphCalls, sources: report.enabled }, 'Đã đổi tệp nhân viên gửi sang tệp của nền tảng');
  return report;
}

const TEN_MINUTES_MS = 10 * 60_000;

export function startPlatformImageSweep(): void {
  const tick = (): void => {
    runDailyPlatformImageSweep().catch((e: Error) => log.error({ err: e.message }, 'Không đổi được tệp nhân viên gửi sang tệp của nền tảng'));
  };
  setTimeout(tick, 90_000).unref();
  setInterval(tick, TEN_MINUTES_MS).unref();
}
