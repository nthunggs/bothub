// Kết nối kênh (/connect): cột trái liệt kê nền tảng (số gian, số gian đang bật bot); bên phải là nền tảng đang chọn với ba tab
// Gian (bảng gian, lọc, áp bot hàng loạt), Cấu hình (app, cầu nối, OAuth), Cấu hình Feedback (riêng Google Business: xin đánh giá Google), Hướng dẫn. Nền tảng và tab nằm trên địa chỉ (?kenh=…&tab=…).
// Mục hệ thống Sapo (?kenh=sapo): kết nối Sapo API. Shopify (?kenh=shopify): cửa hàng Shopify để đọc mô tả sản phẩm. Quảng cáo (?kenh=quang-cao): tài khoản quảng cáo Meta, TikTok qua MCP cho Thống kê › Quảng cáo.
import { Alert, Button, Dropdown, Input, Tag } from 'antd';
import { CaretDown, MagnifyingGlass, Plus } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, errMsg, useApi } from '../../api';
import { useUser } from '../../auth';
import { MODE_LABEL, platformLabel } from '../../lib';
import { PlatformLogo } from '../../pages/inbox/platform';
import type { BackfillJob, Bot, Mode, PageItem, PagesResponse, TodayStats } from '../../types';
import { ConfirmModal, EmptyPanel, LoadState, useNotify } from './bot-kit';
import { BridgeModal, LogoModal, MetaAccountsModal, type BridgeSource, type MetaAppInfo } from './connect-modals';
import { WhatsappConnectButton } from './whatsapp-connect-button';
import { WhatsappQrConnectButton, WhatsappQrSessions } from './whatsapp-qr-connect';
import { WhatsappTokenConnectButton } from './whatsapp-token-connect';
import { IntegrationConfig, IntegrationsError, SharedConfigNote, useIntegrations, type Integration, type IntegrationId } from './integration-config';
import { GuideBody } from './connect-guide';
import { GoogleConnectButtons, GoogleLocationsModal, GoogleOAuthConfig, GooglePageTable, GoogleStatusNote, GoogleSyncButton, useGoogleConnectResult, type GoogleStatus } from './google-connect';
import { PageTable, type ModeField } from './page-table';
import { ZaloBridgeAdmin } from './zalo-admin';
import { AdsConnectionsSection } from './ads-connections';
import { SapoConnectionsSection } from './sapo-connections';
import { ShopifyConnectionsSection } from './shopify-connections';
import { GoogleReviewAskCard } from '../settings/google-review-ask-card';
import '../settings/settings.css';
import { ThreadsAccountsNote, ThreadsConnectButton, useThreadsConnectResult, type ThreadsStatus } from './threads-connect';

interface AutoConfirm {
  page: PageItem;
  /** null = đang bật lại bot cho page đã có chế độ tự gửi */
  field: ModeField | null;
}
const META_ERROR: Record<string, string> = {
  chua_bat: 'Kênh Meta chưa bật trên máy chủ',
  het_han: 'Phiên nối đã hết hạn, bấm nối lại',
  khong_co_quyen: 'Chỉ Quản trị được nối Facebook/Instagram',
  huy: 'Đã huỷ nối Facebook/Instagram',
  meta: 'Meta báo lỗi khi nối, thử lại sau',
};
const MODE_ORDER: Record<Mode, number> = { off: 0, draft: 1, auto: 2 };
const FIELD_LABEL: Record<ModeField, string> = { mode_inbox: 'tin nhắn inbox', mode_comment: 'comment', mode_private_reply: 'nhắn riêng người comment' };
const UNSUPPORTED = 'Chưa hỗ trợ';
const OTHERS = 'khac';

/** Tab Cấu hình Feedback của Google Business: cài đặt xin đánh giá Google; danh sách kho lấy từ Sapo để nối cửa hàng với kho */
function FeedbackConfig() {
  const sapo = useApi<{ locations: { id: string; name: string }[] }>('/users/sapo-accounts');
  return <GoogleReviewAskCard sapoLocations={sapo.data?.locations ?? null} sapoError={sapo.error} />;
}

type TabKey = 'gian' | 'cau-hinh' | 'feedback' | 'huong-dan';
type Filter = 'all' | 'on' | 'nobot';

/**
 * Mô tả từng nền tảng. `platforms` = giá trị pages.platform thuộc nền tảng; `logo` = khoá logo; `sub` = một dòng mô tả dưới tên.
 * `integ` = nhóm cấu hình tích hợp; `config` = nền tảng này giữ khối cấu hình của nhóm; `configAt` = khoá nền tảng giữ cấu hình khi dùng chung.
 * `guide` = khoá hướng dẫn trong connect-guide; `system` = mục hệ thống (không có gian).
 */
interface Kind {
  key: string;
  logo: string;
  title: string;
  sub: string;
  platforms: string[];
  integ?: IntegrationId;
  config?: boolean;
  configAt?: string;
  guide?: string;
  note?: string;
  bridge?: { source: BridgeSource; label: string };
  meta?: boolean;
  qr?: boolean;
  whatsapp?: boolean;
  google?: boolean;
  threads?: boolean;
  /** Mục Quảng cáo: kết nối tài khoản quảng cáo, không có gian */
  ads?: boolean;
  /** Mục Sapo: kết nối Sapo API, không có gian */
  sapo?: boolean;
  /** Mục Shopify: kết nối cửa hàng Shopify để đọc mô tả sản phẩm, không có gian */
  shopify?: boolean;
  system?: boolean;
  soon?: boolean;
}
const KINDS: Kind[] = [
  { key: 'facebook', logo: 'facebook', title: 'Facebook', sub: 'Tin nhắn Messenger và bình luận trên Trang', platforms: ['facebook'], integ: 'meta', config: true, meta: true, guide: 'facebook' },
  { key: 'instagram', logo: 'instagram', title: 'Instagram', sub: 'Tin nhắn và bình luận của tài khoản Instagram chuyên nghiệp', platforms: ['instagram'], integ: 'meta', configAt: 'facebook', meta: true, guide: 'facebook' },
  { key: 'threads', logo: 'threads', title: 'Threads', sub: 'Câu trả lời dưới bài và lần nhắc tên, nhân viên trả lời công khai', platforms: ['threads'], integ: 'threads', config: true, threads: true, guide: 'threads' },
  { key: 'whatsapp', logo: 'whatsapp', title: 'WhatsApp', sub: 'Tin nhắn WhatsApp qua Cloud API (dùng chung app Meta) hoặc quét mã QR như WhatsApp Web', platforms: ['whatsapp', 'whatsapp_qr'], integ: 'meta', configAt: 'facebook', whatsapp: true, guide: 'whatsapp' },
  { key: 'shopee', logo: 'shopee', title: 'Shopee', sub: 'Chat với người mua qua dịch vụ cầu nối', platforms: ['shopee'], integ: 'shopee', config: true, bridge: { source: 'shopee', label: 'Thêm gian Shopee' }, guide: 'shopee' },
  { key: 'tiktok_shop', logo: 'tiktok_shop', title: 'TikTok Shop', sub: 'Chat với người mua qua dịch vụ cầu nối', platforms: ['tiktok_shop'], integ: 'tiktok', config: true, bridge: { source: 'tiktok_shop', label: 'Thêm gian TikTok Shop' }, guide: 'tiktok' },
  { key: 'tiktok', logo: 'tiktok', title: 'TikTok Social', sub: 'Bình luận dưới video của tài khoản TikTok, trả lời công khai', platforms: ['tiktok'], integ: 'tiktok', configAt: 'tiktok_shop', bridge: { source: 'tiktok_comment', label: 'Thêm gian TikTok Social' }, guide: 'tiktok' },
  { key: 'zalo_oa', logo: 'zalo_oa', title: 'Zalo OA', sub: 'Tin nhắn Zalo Official Account', platforms: ['zalo_oa'], integ: 'zalo', config: true, bridge: { source: 'zalo_oa', label: 'Thêm gian Zalo OA' }, guide: 'zalo' },
  { key: 'zalo_personal', logo: 'zalo_personal', title: 'Zalo cá nhân', sub: 'Bot chỉ nhận tin, không soạn hay gửi', platforms: ['zalo_personal'], integ: 'zalo', configAt: 'zalo_oa', bridge: { source: 'zalo_personal', label: 'Thêm gian Zalo cá nhân' }, qr: true, guide: 'zalo' },
  { key: 'google', logo: 'google', title: 'Google Business', sub: 'Đánh giá Google, trả lời công khai', platforms: ['google'], google: true, guide: 'google' },
  { key: 'sapo', logo: 'sapo', title: 'Sapo', sub: 'Đọc đơn hàng, sản phẩm, tồn kho và doanh thu của cửa hàng Sapo; bot chọn cửa hàng ở Cài đặt bot → Bot và nguồn giá', platforms: [], sapo: true, system: true },
  { key: 'shopify', logo: 'shopify', title: 'Shopify', sub: 'Đọc mô tả sản phẩm của cửa hàng Shopify theo SKU (thành phần, cách dùng, công dụng, lưu ý) để bot và trợ lý soạn tư vấn; chọn cửa hàng nguồn ở Cài đặt bot → Thành phần và hướng dẫn sử dụng', platforms: [], shopify: true, system: true, guide: 'shopify' },
  { key: 'quang-cao', logo: 'ads', title: 'Quảng cáo', sub: 'Đọc chi phí và kết quả quảng cáo Meta, TikTok qua MCP, đặt cạnh đơn hàng ở Thống kê › Quảng cáo', platforms: [], ads: true, system: true },
  { key: 'lark', logo: 'lark', title: 'Lark', sub: 'Nhân viên đăng nhập bằng Lark; cùng app gửi cảnh báo vận hành (Cài đặt bot → Cảnh báo Lark)', platforms: [], integ: 'lark', config: true, system: true, guide: 'lark' },
  { key: 'hub', logo: 'other', title: 'Hub đăng nhập', sub: 'Tuỳ chọn: nhân viên vào botHub bằng vé do hub của công ty cấp; không dùng hub thì để trống', platforms: [], integ: 'hub', config: true, system: true },
  { key: 'don-vi-van-hanh', logo: 'other', title: 'Đơn vị vận hành', sub: 'Tên pháp nhân, mã số thuế, địa chỉ và email hiện ở trang chính sách quyền riêng tư và trang xoá dữ liệu', platforms: [], integ: 'operator', config: true, system: true },
];
const KNOWN = new Set(KINDS.flatMap((k) => k.platforms));
/** Mục gom các gian thuộc nền tảng botHub chưa có mục riêng */
const OTHER_KIND: Kind = { key: OTHERS, logo: 'other', title: 'Nền tảng khác', sub: 'Gian thuộc nền tảng chưa có mục riêng', platforms: [] };

/** Nhãn trạng thái cạnh tên nền tảng: tính từ cấu hình thật (Quản trị), vai khác thấy nhãn chung. */
function kindStatus(k: Kind, cfg: Integration | undefined, isAdmin: boolean, count: number, google: GoogleStatus | null, conns: { sapo: unknown[]; ads: unknown[]; shopify?: { last_check_ok: boolean | null }[] } | null): { text: string; ok: boolean } {
  if (k.soon) return { text: 'Sắp hỗ trợ', ok: false };
  if (k.ads) return conns?.ads.length ? { text: `Đã nối ${conns.ads.length} kết nối quảng cáo`, ok: true } : { text: 'Chưa nối tài khoản quảng cáo', ok: false };
  if (k.sapo) return conns?.sapo.length ? { text: `Đã nối ${conns.sapo.length} cửa hàng Sapo`, ok: true } : { text: 'Chưa nối Sapo', ok: false };
  if (k.shopify) {
    const list = conns?.shopify ?? [];
    if (!list.length) return { text: 'Chưa nối Shopify', ok: false };
    // Lần kiểm gần nhất thất bại thì không báo xanh: kết nối có đó nhưng bot chưa đọc được cửa hàng
    const bad = list.filter((s) => s.last_check_ok === false).length;
    if (bad) return { text: bad === list.length ? 'Shopify chưa kết nối được' : `${bad}/${list.length} cửa hàng Shopify chưa kết nối được`, ok: false };
    return { text: `Đã nối ${list.length} cửa hàng Shopify`, ok: true };
  }
  if (k.threads) {
    if (isAdmin && cfg && !cfg.configured) return { text: 'Chưa cấu hình app Threads', ok: false };
    return count > 0 ? { text: `Đã nối ${count} tài khoản Threads`, ok: true } : { text: 'Chưa nối tài khoản Threads', ok: false };
  }
  if (k.google) {
    const n = google?.logins.length ?? 0;
    return n > 0 ? { text: `Đã nối ${n} tài khoản Google`, ok: true } : { text: count > 0 ? `${count} địa điểm` : 'Chưa nối tài khoản Google', ok: count > 0 };
  }
  if (k.key === OTHERS) return { text: 'Chưa có mục riêng', ok: true };
  if (!isAdmin || !cfg) return { text: k.integ === 'meta' ? 'Nối qua app Meta' : 'Qua dịch vụ cầu nối', ok: true };
  if (k.integ === 'meta') return !cfg.configured ? { text: 'Chưa cấu hình app Meta', ok: false } : count > 0 ? { text: 'Đã nối qua app Meta', ok: true } : { text: 'App Meta sẵn sàng, chưa có gian', ok: false };
  if (k.key === 'hub' && !cfg.configured) return { text: 'Không dùng', ok: true };
  if (k.system) return cfg.configured ? { text: 'Đã cấu hình', ok: true } : { text: 'Chưa cấu hình', ok: false };
  return cfg.configured ? { text: 'Đã cấu hình cầu nối', ok: true } : { text: 'Chưa cấu hình cầu nối', ok: false };
}

/** Bỏ dấu, chữ thường: gõ "ha noi" vẫn ra gian có "Hà Nội" trong tên. */
const fold = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();

export function ConnectPage() {
  const user = useUser();
  const toast = useNotify();
  const isAdmin = user.role === 'admin';
  const stats = useApi<TodayStats>('/stats/today');
  const pages = useApi<PagesResponse>('/pages');
  const bots = useApi<{ bots: Bot[] }>('/bots');
  // Cấu hình tích hợp (app Meta, cầu nối, app Lark): chỉ Quản trị xem và sửa
  const integrations = useIntegrations(isAdmin);
  const integOf = (id: IntegrationId | undefined): Integration | undefined => (id ? integrations.data?.integrations.find((x) => x.id === id) : undefined);
  const reloadIntegrations = integrations.reload;
  // App Meta đang cấu hình: có app thứ hai thì nút nối cho chọn app
  const metaApps = useApi<{ apps: MetaAppInfo[] }>(isAdmin ? '/channels/meta/apps' : null);
  // Việc kéo lịch sử gần nhất của từng gian: chỉ Quản trị xem được; còn việc chờ/đang chạy thì hỏi lại mỗi 5 giây
  const backfillRes = useApi<{ jobs: BackfillJob[] }>(isAdmin ? '/channels/backfills' : null);
  const backfills = Object.fromEntries((backfillRes.data?.jobs ?? []).map((j) => [j.page_id, j]));
  const backfillActive = (backfillRes.data?.jobs ?? []).some((j) => j.status === 'queued' || j.status === 'running');
  const reloadBackfills = backfillRes.reload;
  useEffect(() => {
    if (!backfillActive) return;
    const t = window.setInterval(reloadBackfills, 5000);
    return () => window.clearInterval(t);
  }, [backfillActive, reloadBackfills]);
  const [autoConfirm, setAutoConfirm] = useState<AutoConfirm | null>(null);
  const [disconnect, setDisconnect] = useState<PageItem | null>(null);
  const [metaAdding, setMetaAdding] = useState(false);
  const [bridge, setBridge] = useState<Kind | null>(null);
  const [logoOf, setLogoOf] = useState<PageItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<number[]>([]);
  const [params, setParams] = useSearchParams();
  // Google Business: trạng thái OAuth, tài khoản đã nối; nối xong thì mở hộp chọn địa điểm
  const googleStatus = useApi<GoogleStatus>(isAdmin ? '/channels/google/status' : null);
  const [googleAdding, setGoogleAdding] = useState(false);
  const reloadGoogle = googleStatus.reload;
  const onGoogleConnected = useCallback(() => {
    reloadGoogle();
    setGoogleAdding(true);
  }, [reloadGoogle]);
  useGoogleConnectResult(onGoogleConnected);
  // Threads: trạng thái app, tài khoản đã nối và lần đồng bộ gần nhất
  const threadsStatus = useApi<ThreadsStatus>(isAdmin ? '/channels/threads/status' : null);
  // Sapo, Shopify, Quảng cáo: số kết nối cho nhãn trạng thái; khối kết nối tự tải chi tiết
  const dataConns = useApi<{ sapo: unknown[]; ads: unknown[]; shopify?: { last_check_ok: boolean | null }[] }>(isAdmin ? '/data-connections' : null);
  const reloadThreads = threadsStatus.reload;
  const reloadPages = pages.reload;
  const onThreadsConnected = useCallback(() => {
    reloadThreads();
    reloadPages();
  }, [reloadThreads, reloadPages]);
  useThreadsConnectResult(onThreadsConnected);

  // Kết quả nối Facebook/Instagram do máy chủ gắn lên địa chỉ khi Meta chuyển về: báo, rồi mở Facebook để chọn page
  useEffect(() => {
    const err = params.get('meta_error');
    const connected = params.get('meta_connected');
    if (!err && connected === null) return;
    if (err) toast(META_ERROR[err] ?? 'Nối Facebook/Instagram không thành công', 'error');
    else {
      toast(`Đã lưu quyền cho ${connected} page và tài khoản Instagram. Chọn page muốn bot nhận tin`);
      setMetaAdding(true);
    }
    const next = new URLSearchParams(params);
    next.delete('meta_error');
    next.delete('meta_connected');
    if (!next.get('kenh')) next.set('kenh', 'facebook');
    setParams(next, { replace: true });
  }, [params, setParams, toast]);

  const patch = async (p: PageItem, body: Record<string, unknown>, okText: string): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await api<{ bot_takes_over?: number }>(`/pages/${p.id}`, { method: 'PATCH', body });
      toast(r.bot_takes_over ? `${okText}. ${r.bot_takes_over} hội thoại nhân viên đang giữ sẽ về bot khi khách nhắn tin tiếp theo` : okText);
      pages.reload();
      return true;
    } catch (e) {
      toast(errMsg(e), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const onMode = (p: PageItem, field: ModeField, mode: Mode): void => {
    // Trưởng nhóm và Quản lý chỉ hạ chế độ (Tự gửi → Nháp → Tắt); máy chủ cũng chặn nếu bỏ qua bước này
    if (!isAdmin && MODE_ORDER[mode] > MODE_ORDER[p[field]]) {
      toast('Chỉ Quản trị bật lên Tự gửi/Nháp', 'error');
      return;
    }
    if (mode === 'auto') setAutoConfirm({ page: p, field });
    else void patch(p, { [field]: mode }, `Đã chuyển ${FIELD_LABEL[field]} của ${p.name} sang ${MODE_LABEL[mode].toLowerCase()}`);
  };

  const onToggle = (p: PageItem, v: boolean): void => {
    const hasAuto = p.mode_inbox === 'auto' || p.mode_comment === 'auto' || p.mode_private_reply === 'auto';
    if (v && hasAuto) setAutoConfirm({ page: p, field: null });
    else void patch(p, { enabled: v }, v ? `Đã bật bot cho ${p.name}` : `Đã tắt bot cho ${p.name}`);
  };

  const onBackfill = (pp: PageItem): void => {
    setBusy(true);
    api(`/channels/pages/${pp.id}/backfill`, { method: 'POST', body: { days: 7 } })
      .then(() => toast(`Đang kéo lịch sử 7 ngày của ${pp.name}. Tin cũ vào hộp thư, bot không trả lời, không tính chưa đọc`))
      .catch((e: unknown) => toast(errMsg(e), 'error'))
      .finally(() => {
        setBusy(false);
        reloadBackfills();
      });
  };

  const all = useMemo(() => (pages.data?.groups ?? []).flatMap((g) => g.pages), [pages.data]);
  const botList = bots.data?.bots ?? [];
  const others = all.filter((p) => !KNOWN.has(p.platform));
  const kinds = useMemo(() => [...KINDS.filter((k) => !k.system), ...(others.length > 0 ? [OTHER_KIND] : []), ...KINDS.filter((k) => k.system && isAdmin)], [others.length, isAdmin]);
  const pagesOf = (k: Kind): PageItem[] => (k.key === OTHERS ? others : all.filter((p) => k.platforms.includes(p.platform)));
  const q = fold(query.trim());
  const match = (p: PageItem): boolean => !q || fold(`${p.name} ${p.code ?? ''}`).includes(q);

  // Nền tảng đang mở: lấy từ địa chỉ; không có thì nền tảng đầu tiên đã có gian
  const firstUsed = kinds.find((k) => !k.system && pagesOf(k).length > 0)?.key ?? 'facebook';
  const kindKey = kinds.some((k) => k.key === params.get('kenh')) ? params.get('kenh')! : firstUsed;
  const kind = kinds.find((k) => k.key === kindKey) ?? kinds[0]!;
  const tabs: [TabKey, string][] = [
    ...(kind.system ? [] : [['gian', `Gian (${pagesOf(kind).length})`] as [TabKey, string]]),
    ...(isAdmin && !kind.soon && kind.key !== OTHERS ? [['cau-hinh', kind.ads || kind.sapo || kind.shopify ? 'Kết nối' : 'Cấu hình'] as [TabKey, string]] : []),
    // Google Business: cài đặt xin đánh giá (cửa hàng nối kho, link đánh giá, ảnh khi gửi link, mẫu tin), chỉ Quản trị
    ...(isAdmin && kind.google ? [['feedback', 'Cấu hình Feedback'] as [TabKey, string]] : []),
    ...(kind.guide ? [['huong-dan', 'Hướng dẫn'] as [TabKey, string]] : []),
  ];
  const tabParam = params.get('tab') as TabKey | null;
  const tab: TabKey = tabs.some(([t]) => t === tabParam) ? tabParam! : tabs[0]?.[0] ?? 'gian';
  const open = (key: string, t?: TabKey, f: Filter = 'all'): void => {
    const next = new URLSearchParams(params);
    next.set('kenh', key);
    if (t) next.set('tab', t);
    else next.delete('tab');
    setParams(next);
    setFilter(f);
    setSelected([]);
  };

  const list = pagesOf(kind).filter(match);
  const shown = list.filter((p) => filter === 'all' || (filter === 'on' ? p.enabled : p.bot_id === null));
  const noBot = all.filter((p) => p.bot_id === null && p.platform !== 'google');
  const pending = stats.data?.pendingSuggestions ?? 0;
  const usedKinds = new Set(all.map((p) => (KNOWN.has(p.platform) ? KINDS.find((k) => k.platforms.includes(p.platform))?.key : OTHERS)));

  const applyBot = async (botId: number | null): Promise<void> => {
    const ids = [...selected];
    setBusy(true);
    let ok = 0;
    for (const id of ids) {
      try {
        await api(`/pages/${id}`, { method: 'PATCH', body: { bot_id: botId } });
        ok += 1;
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    }
    setBusy(false);
    setSelected([]);
    pages.reload();
    if (ok > 0) toast(botId ? `Đã áp ${botList.find((b) => b.id === botId)?.name ?? 'bot'} cho ${ok} gian` : `Đã bỏ chọn bot ở ${ok} gian`);
  };

  const table = (rows: PageItem[]): ReactNode => (
    <PageTable
      pages={rows}
      bots={botList}
      isAdmin={isAdmin}
      onToggle={onToggle}
      onMode={onMode}
      onBot={(pp, id) => void patch(pp, { bot_id: id }, 'Đã đổi bot áp dụng')}
      onDisconnect={setDisconnect}
      onCode={(pp, code) => void patch(pp, { code }, code ? `Đã đặt ký hiệu ${code} cho ${pp.name}` : `Đã bỏ ký hiệu của ${pp.name}`)}
      onSapoLocation={isAdmin ? (pp, loc) => void patch(pp, { sapo_location_id: loc }, loc ? `Đã chọn kho Sapo ${loc} cho đơn bot của ${pp.name}` : `Đã bỏ kho Sapo của ${pp.name}`) : undefined}
      onOrderConfirm={isAdmin ? (pp, text) => patch(pp, { order_confirm_text: text }, text ? `Đã lưu tin xác nhận đơn hàng của ${pp.name}` : `${pp.name} dùng tin xác nhận đơn hàng mặc định`) : undefined}
      onOrderBot={isAdmin ? (pp, v) => void patch(pp, { order_bot: v }, v ? `Đã bật bot tư vấn và tạo đơn cho ${pp.name}, bot theo cột Nháp hoặc Tự gửi của gian` : `Đã tắt bot tư vấn và tạo đơn cho ${pp.name}, gian dùng bot cũ`) : undefined}
      onLogo={isAdmin ? setLogoOf : undefined}
      backfills={backfills}
      onBackfill={isAdmin ? onBackfill : undefined}
      selectedIds={isAdmin ? selected : undefined}
      onSelect={isAdmin ? setSelected : undefined}
    />
  );

  /** Nút nối, thêm gian của nền tảng đang mở (chỉ Quản trị). */
  const kindActions = (k: Kind, empty: boolean): ReactNode => {
    if (!isAdmin) return null;
    return (
      <>
        {k.meta && (
          <>
            <Button onClick={() => setMetaAdding(true)}>Chọn Trang từ Meta</Button>
            {(metaApps.data?.apps.length ?? 0) > 1 ? (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [...(metaApps.data?.apps ?? [])]
                    .sort((a, b) => Number(a.key === 'legacy') - Number(b.key === 'legacy'))
                    .map((a) => ({ key: a.key, label: <a href={`/api/channels/meta/connect?app=${a.key}`}>{a.label}</a> })),
                }}
              >
                <Button type="primary" title="Chọn app Meta rồi đăng nhập Facebook để cấp quyền cho các Trang và tài khoản Instagram bạn quản lý">Nối Facebook/Instagram</Button>
              </Dropdown>
            ) : (
              <Button type="primary" href="/api/channels/meta/connect" title="Đăng nhập Facebook để cấp quyền cho các Trang và tài khoản Instagram bạn quản lý">
                Nối Facebook/Instagram
              </Button>
            )}
          </>
        )}
        {k.threads && <ThreadsConnectButton status={threadsStatus.data} />}
        {k.google && <GoogleSyncButton pages={all.filter((p) => p.platform === 'google')} />}
        {k.google && <GoogleConnectButtons status={googleStatus.data} onAdd={() => setGoogleAdding(true)} />}
        {k.whatsapp && !empty && <WhatsappTokenConnectButton bots={botList} onDone={pages.reload} />}
        {k.whatsapp && !empty && <WhatsappQrConnectButton onDone={pages.reload} label="Quét mã QR" />}
        {k.whatsapp && !empty && <WhatsappConnectButton onDone={pages.reload} label="Nối bằng đăng ký nhúng" primary />}
        {/* Nối nick Zalo cá nhân bằng mã QR nằm ở tab Cấu hình (trước đây mở trang quản trị riêng của cầu nối) */}
        {k.qr && <Button onClick={() => open(k.key, 'cau-hinh')}>Quét QR nối nick</Button>}
        {k.bridge && (
          <Button type="primary" icon={<Plus size={16} />} onClick={() => setBridge(k)}>
            {k.bridge.label}
          </Button>
        )}
      </>
    );
  };

  const cfg = integOf(kind.integ);
  const status = kindStatus(kind, cfg, isAdmin, pagesOf(kind).length, googleStatus.data, dataConns.data ?? null);
  const sharedWith = kind.configAt ? KINDS.find((k) => k.key === kind.configAt) : undefined;
  const nOn = list.filter((p) => p.enabled).length;
  const nNoBot = list.filter((p) => p.bot_id === null).length;
  const googleTable = kind.google && isAdmin && pagesOf(kind).length > 0;

  const railItem = (k: Kind): ReactNode => {
    const ks = pagesOf(k);
    const n = q ? ks.filter(match).length : ks.length;
    const on = ks.filter((p) => p.enabled).length;
    return (
      <button key={k.key} type="button" className={`pk-conn-rail-item${k.key === kind.key ? ' on' : ''}${k.soon ? ' soon' : ''}`} onClick={() => open(k.key)} aria-current={k.key === kind.key ? 'page' : undefined}>
        <PlatformLogo platform={k.logo} size={24} />
        <span className="pk-conn-rail-name">{k.title}</span>
        {on > 0 && <span className="pk-conn-rail-on">{on} bật</span>}
        {!k.system && !k.soon && <span className="pk-conn-rail-count">{n}</span>}
      </button>
    );
  };
  const groups: [string, Kind[]][] = [
    ['Đang dùng', kinds.filter((k) => !k.system && usedKinds.has(k.key))],
    ['Chưa có gian', kinds.filter((k) => !k.system && !usedKinds.has(k.key))],
    ['Hệ thống', kinds.filter((k) => k.system)],
  ];
  const nKinds = usedKinds.size;

  return (
    <>
      <div className="pk-conn-head">
        <div>
          <h2 className="pk-bot-title">Kết nối kênh</h2>
          {pages.data && (
            <p className="pk-conn-summary">
              {all.length} gian trên {nKinds} nền tảng · {all.filter((p) => p.enabled).length} gian bot đang bật · {noBot.length} gian chưa chọn bot
            </p>
          )}
        </div>
        <div className="pk-bot-head-extra">
          <Input
            allowClear
            className="pk-conn-search"
            prefix={<MagnifyingGlass size={16} />}
            placeholder="Tìm gian theo tên hoặc ký hiệu"
            aria-label="Tìm gian theo tên hoặc ký hiệu"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {isAdmin && (
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  ...KINDS.filter((k) => !k.system && !k.soon).map((k) => ({ key: k.key, label: k.title, icon: <PlatformLogo platform={k.logo} size={18} /> })),
                ],
                onClick: ({ key }) => open(key, 'gian'),
              }}
            >
              <Button type="primary" icon={<Plus size={16} />}>
                Kết nối kênh mới <CaretDown size={12} />
              </Button>
            </Dropdown>
          )}
        </div>
      </div>

      {(noBot.length > 0 || pending > 0) && (
        <div className="pk-conn-chips">
          {noBot.length > 0 && (
            <button type="button" className="pk-conn-chip is-warn" onClick={() => { const k = kinds.find((x) => pagesOf(x).some((p) => p.bot_id === null && p.platform !== 'google')); if (k) open(k.key, 'gian', 'nobot'); }}>
              <i />{noBot.length} gian chưa chọn bot
            </button>
          )}
          {pending > 0 && (
            <Link className="pk-conn-chip is-info" to="/bot/so-tay">
              <i />{pending} đề xuất chờ duyệt trong sổ tay
            </Link>
          )}
        </div>
      )}

      {!isAdmin && <Alert type="info" showIcon message="Bạn chỉ hạ được chế độ bot (Tự gửi → Nháp → Tắt) ở các gian mình phụ trách. Bật bot, bật lên Tự gửi/Nháp, nối kênh và các thiết lập khác do Quản trị làm." />}
      {isAdmin && <IntegrationsError error={integrations.error} />}

      <LoadState loading={pages.loading || bots.loading} error={pages.error ?? bots.error} onRetry={() => { pages.reload(); bots.reload(); }}>
        <div className="pk-conn">
          <nav className="pk-conn-rail" aria-label="Nền tảng">
            {groups.map(([label, ks]) =>
              ks.length > 0 && (
                <div key={label} className="pk-conn-rail-group">
                  <div className="pk-conn-rail-label">{label}</div>
                  {ks.map(railItem)}
                </div>
              ),
            )}
          </nav>

          <section className="pk-conn-main" aria-label={kind.title}>
            <div className="pk-conn-main-head">
              <div className="pk-conn-main-title">
                <PlatformLogo platform={kind.logo} size={40} />
                <div>
                  <div className="pk-conn-main-name">
                    <h3>{kind.title}</h3>
                    <Tag className={`pk-conn-status${status.ok ? ' ok' : ''}`}>{status.text}</Tag>
                  </div>
                  <p>{kind.sub}</p>
                </div>
              </div>
              <div className="pk-bot-head-extra">{kindActions(kind, pagesOf(kind).length === 0)}</div>
            </div>

            <div className="pk-conn-tabs" role="tablist">
              {tabs.map(([t, label]) => (
                <button key={t} type="button" role="tab" aria-selected={t === tab} className={t === tab ? 'on' : ''} onClick={() => open(kind.key, t, filter)}>
                  {label}
                </button>
              ))}
            </div>

            {tab === 'gian' && (
              <>
                {kind.soon ? (
                  <EmptyPanel title={UNSUPPORTED} text="Mục này sẽ mở khi botHub đọc được bình luận Threads." />
                ) : pagesOf(kind).length === 0 ? (
                  kind.whatsapp && isAdmin ? (
                    <div className="pk-conn-options">
                      <div>
                        <b>Đăng ký nhúng</b>
                        <p>Đăng nhập Meta, chọn số WhatsApp Business. Số vẫn dùng song song app WhatsApp Business trên điện thoại.</p>
                        <WhatsappConnectButton onDone={pages.reload} label="Nối bằng đăng ký nhúng" primary />
                      </div>
                      <div>
                        <b>Nối bằng token</b>
                        <p>Dán Phone number ID và token người dùng hệ thống lấy từ Meta Business. Số chạy hoàn toàn trên Cloud API.</p>
                        <WhatsappTokenConnectButton bots={botList} onDone={pages.reload} />
                      </div>
                      <div>
                        <b>Quét mã QR (như WhatsApp Web)</b>
                        <p>Quét mã bằng điện thoại để liên kết số, không cần tài khoản doanh nghiệp. Không chính thức: WhatsApp có thể khóa số, nên thử bằng số phụ trước.</p>
                        <WhatsappQrConnectButton onDone={pages.reload} />
                      </div>
                    </div>
                  ) : (
                    <EmptyPanel title="Chưa có gian nào" text={isAdmin ? 'Bấm nút nối ở trên. Gian mới luôn ở trạng thái tắt; các bước chuẩn bị xem ở tab Hướng dẫn.' : 'Quản trị nối gian cho nền tảng này.'} />
                  )
                ) : googleTable ? (
                  <>
                    <GooglePageTable key={pagesOf(kind).map((p) => p.id).join(',')} bots={botList} onChanged={pages.reload} />
                  </>
                ) : (
                  <>
                    {kind.whatsapp && isAdmin && <WhatsappQrSessions onChanged={pages.reload} />}
                    {kind.threads && isAdmin && <ThreadsAccountsNote status={threadsStatus.data} onChanged={reloadThreads} />}
                    <div className="pk-conn-toolbar">
                      <div className="pk-conn-filters" role="group" aria-label="Lọc gian">
                        {([['all', `Tất cả ${list.length}`], ['on', `Bot đang bật ${nOn}`], ['nobot', `Chưa chọn bot ${nNoBot}`]] as [Filter, string][]).map(([f, label]) => (
                          <button key={f} type="button" className={f === filter ? 'on' : ''} aria-pressed={f === filter} onClick={() => { setFilter(f); setSelected([]); }}>
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="pk-bot-head-extra">
                        {kind.note && <span className="pk-bot-muted">{kind.note}</span>}
                        {isAdmin && (
                          <Dropdown
                            trigger={['click']}
                            disabled={selected.length === 0 || busy}
                            menu={{
                              items: [...botList.map((b) => ({ key: String(b.id), label: b.name })), { type: 'divider' as const }, { key: '', label: 'Bỏ chọn bot' }],
                              onClick: ({ key }) => void applyBot(key ? Number(key) : null),
                            }}
                          >
                            <Button disabled={selected.length === 0 || busy}>
                              {selected.length > 0 ? `Áp bot cho ${selected.length} gian đã chọn` : 'Áp bot cho gian đã chọn'} <CaretDown size={12} />
                            </Button>
                          </Dropdown>
                        )}
                      </div>
                    </div>
                    {shown.length > 0 ? table(shown) : <p className="pk-conn-empty">{q ? `Không có gian nào khớp "${query.trim()}".` : 'Không có gian nào khớp bộ lọc.'}</p>}
                  </>
                )}
              </>
            )}

            {tab === 'cau-hinh' && (
              <div className="pk-conn-body">
                {sharedWith && <SharedConfigNote item={cfg} where={sharedWith.title} onOpen={() => open(sharedWith.key, 'cau-hinh')} />}
                {cfg && kind.config && <IntegrationConfig item={cfg} onChanged={() => { reloadIntegrations(); metaApps.reload(); }} />}
                {kind.google && <GoogleOAuthConfig onChanged={reloadGoogle} />}
                {kind.google && <GoogleStatusNote status={googleStatus.data} />}
                {/* Tài khoản ở cầu nối Zalo: OA đã nối, nick cá nhân, mã QR (thay trang quản trị riêng của cầu nối) */}
                {(kind.key === 'zalo_oa' || kind.key === 'zalo_personal') && <ZaloBridgeAdmin key={kind.key} mode={kind.key === 'zalo_oa' ? 'oa' : 'personal'} known={kind.key === 'zalo_personal' ? pagesOf(kind).flatMap((p) => (p.external_id ? [{ alias: p.external_id, name: p.name }] : [])) : []} />}
                {kind.sapo && <SapoConnectionsSection onChanged={dataConns.reload} />}
                {kind.shopify && <ShopifyConnectionsSection onChanged={dataConns.reload} />}
                {kind.ads && <AdsConnectionsSection onChanged={dataConns.reload} />}
                {!sharedWith && !(cfg && kind.config) && !kind.google && !kind.ads && !kind.sapo && !kind.shopify && <p className="pk-bot-muted">Nền tảng này không cần cấu hình riêng.</p>}
              </div>
            )}

            {tab === 'feedback' && kind.google && isAdmin && (
              <div className="pk-conn-body">
                <FeedbackConfig />
              </div>
            )}

            {tab === 'huong-dan' && kind.guide && (
              <div className="pk-conn-body">
                <GuideBody guideKey={kind.guide} />
              </div>
            )}
          </section>
        </div>
      </LoadState>

      {isAdmin && <GoogleLocationsModal open={googleAdding} bots={botList} onClose={() => setGoogleAdding(false)} onAdded={pages.reload} />}

      {autoConfirm && (
        <ConfirmModal
          title={autoConfirm.field ? 'Chuyển sang Tự gửi?' : 'Bật lại bot tự gửi?'}
          confirmLabel="Xác nhận tự gửi"
          danger
          busy={busy}
          onCancel={() => setAutoConfirm(null)}
          onConfirm={() =>
            void patch(
              autoConfirm.page,
              autoConfirm.field ? { [autoConfirm.field]: 'auto', confirm_auto: true } : { enabled: true, confirm_auto: true },
              autoConfirm.field ? `${autoConfirm.page.name}: ${FIELD_LABEL[autoConfirm.field]} đã chuyển sang tự gửi` : `Đã bật bot tự gửi cho ${autoConfirm.page.name}`,
            ).then((ok) => ok && setAutoConfirm(null))
          }
        >
          <ul style={{ paddingLeft: 18 }}>
            <li>
              Page: <strong>{autoConfirm.page.name}</strong> ({platformLabel(autoConfirm.page.platform)})
            </li>
            <li>
              Loại tin: <strong>{autoConfirm.field ? FIELD_LABEL[autoConfirm.field] : 'các loại đang để Tự gửi'}</strong>
            </li>
            <li>
              Từ lúc: <strong>{new Date().toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}</strong>
            </li>
          </ul>
          <p>Bot sẽ gửi thẳng cho khách, không qua nhân viên duyệt. Tắt lại bất cứ lúc nào bằng nút Nháp hoặc Tắt.</p>
        </ConfirmModal>
      )}

      {disconnect && (
        <ConfirmModal
          title={`Ngắt kết nối ${disconnect.name}?`}
          confirmLabel="Ngắt kết nối"
          danger
          busy={busy}
          onCancel={() => setDisconnect(null)}
          onConfirm={() => {
            setBusy(true);
            api(`/pages/${disconnect.id}`, { method: 'DELETE' })
              .then(() => {
                toast(`Đã ngắt kết nối ${disconnect.name}`);
                setDisconnect(null);
                pages.reload();
              })
              .catch((e: unknown) => toast(errMsg(e), 'error'))
              .finally(() => setBusy(false));
          }}
        >
          <p>Bot ngừng nhận tin từ page này và lịch sử hội thoại của page sẽ bị xoá khỏi trang. Khác với Tạm dừng, việc này không hoàn lại được. Muốn dừng tạm thì tắt công tắc Bot.</p>
        </ConfirmModal>
      )}

      {logoOf && <LogoModal page={all.find((p) => p.id === logoOf.id) ?? logoOf} onClose={() => setLogoOf(null)} onDone={() => pages.reload()} />}
      {metaAdding && <MetaAccountsModal bots={botList} onClose={() => setMetaAdding(false)} onAdded={() => pages.reload()} />}
      {bridge?.bridge && (
        <BridgeModal
          source={bridge.bridge.source}
          title={bridge.bridge.label}
          bots={botList}
          onClose={() => setBridge(null)}
          onDone={() => { setBridge(null); pages.reload(); reloadBackfills(); }}
        />
      )}
    </>
  );
}
