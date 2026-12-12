// Nền tảng của hộp thư: màu, logo, ký hiệu gian, cửa sổ trả lời. Mọi thứ theo nền tảng nằm ở đây.
import { ThreadsLogo, type Icon } from '@phosphor-icons/react';
import { LOGO_PATH } from './logo-paths';

/** Logo vẽ bằng biểu tượng Phosphor thay cho đường nét trong LOGO_PATH. */
const LOGO_ICON = { threads: ThreadsLogo } satisfies Record<string, Icon>;
/** Logo dùng ảnh trong web/public. `fill`: ảnh đã có nền riêng, phủ kín ô; không thì đặt gọn trên nền ô. */
const LOGO_IMG: Record<'lark' | 'whatsapp' | 'google' | 'sapo' | 'shopify' | 'ads', { src: string; fill?: boolean }> = { lark: { src: 'platform-lark.png' }, sapo: { src: 'platform-sapo.png' }, shopify: { src: 'platform-shopify.svg' }, ads: { src: 'platform-ads.svg' }, whatsapp: { src: 'platform-whatsapp.png', fill: true }, google: { src: 'platform-google.png' } };

export interface PlatformStyle {
  label: string;
  prefix: string;
  tint: string;
  ink: string;
  bar: string;
  tile: string;
  logo: keyof typeof LOGO_PATH | keyof typeof LOGO_ICON | keyof typeof LOGO_IMG | null;
  /** Cửa sổ trả lời tính từ tin khách cuối (giờ); null = sàn không giới hạn. */
  windowHours: number | null;
  windowName: string;
}

const NEUTRAL: PlatformStyle = { label: 'Khác', prefix: 'KH', tint: '#d7dbda', ink: '#1c2221', bar: '#566360', tile: '#566360', logo: null, windowHours: null, windowName: '' };

const STYLES: Record<string, PlatformStyle> = {
  shopee: { label: 'Shopee', prefix: 'SP', tint: '#f6ddd3', ink: '#8a2f14', bar: '#e2603f', tile: '#ee4d2d', logo: 'shopee', windowHours: 12, windowName: 'hạn trả lời 12 giờ của Shopee' }, // GIẢ ĐỊNH CHƯA XÁC NHẬN: 12 giờ là hạn tạm, chờ Vận hành sàn xác nhận hạn trả lời thật của Shopee rồi sửa ở đây
  tiktok_shop: { label: 'TikTok Seller', prefix: 'TTS', tint: '#d7dbda', ink: '#1c2221', bar: '#3a4140', tile: '#111111', logo: 'tiktok', windowHours: 12, windowName: 'cửa sổ 12 giờ của TikTok Seller' },
  tiktok: { label: 'TikTok Social', prefix: 'TT', tint: '#d7dbda', ink: '#1c2221', bar: '#3a4140', tile: '#111111', logo: 'tiktok', windowHours: null, windowName: '' },
  facebook: { label: 'Facebook', prefix: 'FB', tint: '#d6e2f7', ink: '#1c3f8a', bar: '#3f78e0', tile: '#0866ff', logo: 'facebook', windowHours: 24, windowName: 'cửa sổ 24 giờ của Messenger' },
  instagram: { label: 'Instagram', prefix: 'IG', tint: '#f6d9e3', ink: '#8a1f47', bar: '#d94a7b', tile: '#e4405f', logo: 'instagram', windowHours: 24, windowName: 'cửa sổ 24 giờ của Instagram' },
  zalo_personal: { label: 'Zalo cá nhân', prefix: 'ZC', tint: '#d4e6ef', ink: '#164a63', bar: '#5c9ec0', tile: '#2f7fb0', logo: 'zalo', windowHours: null, windowName: '' },
  zalo_oa: { label: 'Zalo OA', prefix: 'ZL', tint: '#cfe8f5', ink: '#0d5173', bar: '#2a9bd6', tile: '#0068ff', logo: 'zalo', windowHours: 48, windowName: 'cửa sổ 48 giờ của Zalo OA' },
  threads: { label: 'Threads', prefix: 'TH', tint: '#d7dbda', ink: '#1c2221', bar: '#3a4140', tile: '#111111', logo: 'threads', windowHours: null, windowName: '' },
  whatsapp: { label: 'WhatsApp', prefix: 'WA', tint: '#d3ecd9', ink: '#1d5c33', bar: '#35a862', tile: '#25d366', logo: 'whatsapp', windowHours: 24, windowName: 'cửa sổ 24 giờ của WhatsApp' },
  whatsapp_qr: { label: 'WhatsApp QR', prefix: 'WQ', tint: '#d3ecd9', ink: '#1d5c33', bar: '#35a862', tile: '#25d366', logo: 'whatsapp', windowHours: null, windowName: '' },
  lark: { label: 'Lark', prefix: 'LK', tint: '#dbe6fb', ink: '#1a3f9c', bar: '#3370ff', tile: '#3370ff', logo: 'lark', windowHours: null, windowName: '' },
  sapo: { label: 'Sapo', prefix: 'SA', tint: '#d3f0e0', ink: '#0f5c36', bar: '#1fb36a', tile: '#1fb36a', logo: 'sapo', windowHours: null, windowName: '' },
  shopify: { label: 'Shopify', prefix: 'SF', tint: '#e2efcc', ink: '#3f5b12', bar: '#95bf47', tile: '#95bf47', logo: 'shopify', windowHours: null, windowName: '' },
  ads: { label: 'Quảng cáo', prefix: 'QC', tint: '#fde6cf', ink: '#8a4a0b', bar: '#e07b1f', tile: '#e07b1f', logo: 'ads', windowHours: null, windowName: '' },
  google: { label: 'Google', prefix: 'GG', tint: '#dbe6f8', ink: '#1a4a9c', bar: '#4285f4', tile: '#4285f4', logo: 'google', windowHours: null, windowName: '' },
};

export const platformStyle = (p: string): PlatformStyle => STYLES[p] ?? NEUTRAL;

const strip = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd');

/** Ký hiệu gợi ý từ sàn và tên gian, luôn đúng dạng ký hiệu gian: 2–3 chữ hoa, dấu ·, rồi 2–10 chữ hoa hoặc số (vd SP·GHN1). */
export function suggestCode(platform: string, name: string): string {
  const words = strip(name).split(/[^A-Za-z0-9]+/).filter(Boolean);
  let tail = words.map((w) => (/^\d+$/.test(w) ? w : w[0]!.toUpperCase())).join('').slice(0, 4);
  // Tên chỉ một từ (FitLife, nutrabiovietnam): lấy 4 ký tự đầu thay cho một chữ cái
  if (tail.length < 2) tail = words.join('').toUpperCase().slice(0, 4);
  return `${platformStyle(platform).prefix}·${tail.padEnd(2, 'X')}`;
}

/** Ký hiệu gian dạng SÀN·GIAN (vd SP·GHN1): lấy từ cột code của gian (trùng hub); chưa đặt thì tạm suy từ tên. */
export function shopCode(platform: string, name: string, code?: string | null): string {
  return code || suggestCode(platform, name);
}

/** Số giờ còn lại trong cửa sổ trả lời; null nếu sàn không giới hạn hoặc chưa có tin khách. */
export function windowLeftHours(platform: string, lastCustomerAt: string | null, now = Date.now()): number | null {
  const hours = platformStyle(platform).windowHours;
  if (hours === null || !lastCustomerAt) return null;
  return hours - (now - new Date(lastCustomerAt).getTime()) / 3_600_000;
}

/** Thẻ Human Agent của Meta: nhân viên trả lời tin nhắn Messenger/Instagram tới 7 ngày khi gian bật cài đặt `human_agent_reply`. Khớp src/inbox/reply-window.ts. */
export const HUMAN_AGENT_WINDOW_HOURS = 168;
export const HUMAN_AGENT_PLATFORMS: readonly string[] = ['facebook', 'instagram'];

/** Hạn trả lời của nhân viên (giờ) cho hội thoại: gian bật thẻ Human Agent thì tin nhắn Messenger/Instagram (mã m:) là 7 ngày, còn lại theo sàn. */
export function staffWindowHours(platform: string, conversationExternalId: string, humanAgentOn: boolean): number | null {
  if (humanAgentOn && HUMAN_AGENT_PLATFORMS.includes(platform) && conversationExternalId.startsWith('m:')) return HUMAN_AGENT_WINDOW_HOURS;
  return platformStyle(platform).windowHours;
}

/** Trạng thái hạn trả lời của nhân viên cho khung chat: số giờ còn lại và có đang gửi bằng thẻ Human Agent (quá 24 giờ, chưa quá 7 ngày) không. null = không giới hạn hoặc chưa có tin khách. */
export function staffWindowState(c: { platform: string; external_id: string; last_customer_at: string | null }, humanAgentOn: boolean, now = Date.now()): { hoursLeft: number; viaHumanAgent: boolean } | null {
  const hours = staffWindowHours(c.platform, c.external_id, humanAgentOn);
  if (hours === null || !c.last_customer_at) return null;
  const age = (now - new Date(c.last_customer_at).getTime()) / 3_600_000;
  const base = platformStyle(c.platform).windowHours;
  return { hoursLeft: hours - age, viaHumanAgent: hours !== base && base !== null && age > base && age <= hours };
}

/** Số phút khách đang chờ được trả lời: tin cuối cùng là của khách (chưa ai đáp). null khi đã có người đáp hoặc chưa có tin khách. */
export function unansweredMinutes(c: { last_message_at: string | null; last_customer_at: string | null; status: string }, now = Date.now()): number | null {
  if (c.status === 'closed' || !c.last_customer_at) return null;
  const cust = new Date(c.last_customer_at).getTime();
  if (c.last_message_at && new Date(c.last_message_at).getTime() > cust) return null;
  return Math.max(0, Math.floor((now - cust) / 60_000));
}

/** Số phút đã chờ nhân viên nhận; null khi không ở trạng thái chờ. */
export function waitingMinutes(c: { status: string; assignee_user_id: number | null; waiting_since: string | null }, now = Date.now()): number | null {
  if (c.status !== 'staff' || c.assignee_user_id !== null || !c.waiting_since) return null;
  return Math.max(0, Math.floor((now - new Date(c.waiting_since).getTime()) / 60_000));
}

export function fmtMinutes(m: number): string {
  if (m < 60) return `${m} phút`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} giờ` : `${h} giờ ${m % 60} phút`;
}

export function fmtLeft(h: number): string {
  if (h <= 0) return 'hết giờ';
  if (h < 1) return `còn ${Math.max(1, Math.round(h * 60))} phút`;
  return `còn ${Math.floor(h)} giờ`;
}

export function PlatformLogo({ platform, size = 16 }: { platform: string; size?: number }) {
  const s = platformStyle(platform);
  const zalo = s.logo === 'zalo';
  // Logo ảnh nhiều màu (không tự có nền) đặt trên ô trắng viền mảnh; `tile` vẫn là màu nền tảng cho ô chữ cái của gian
  const onWhite = !!s.logo && s.logo in LOGO_IMG && !LOGO_IMG[s.logo as keyof typeof LOGO_IMG].fill;
  return (
    <span className="plogo" style={{ width: size, height: size, background: onWhite ? '#fff' : s.tile, boxShadow: onWhite ? 'inset 0 0 0 1px #e4e7ec' : undefined, borderRadius: Math.max(3, size / 4), display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', lineHeight: 0, verticalAlign: 'middle' }} title={s.label}>
      {!s.logo ? null : s.logo in LOGO_IMG ? (
        (() => {
          const img = LOGO_IMG[s.logo as keyof typeof LOGO_IMG];
          const side = img.fill ? size : size * 0.78;
          return <img src={`${import.meta.env.BASE_URL}${img.src}`} alt="" width={side} height={side} style={{ display: 'block', objectFit: img.fill ? 'cover' : 'contain', borderRadius: img.fill ? 'inherit' : undefined }} />;
        })()
      ) : s.logo in LOGO_ICON ? (
        (() => {
          const I = LOGO_ICON[s.logo as keyof typeof LOGO_ICON];
          return <I size={size * 0.72} weight="bold" color="#fff" aria-hidden="true" />;
        })()
      ) : (
        <svg width={size * 0.66} height={size * 0.66} viewBox={zalo ? '0 6.5 24 11' : '0 0 24 24'} fill="#fff" aria-hidden="true" style={{ display: 'block' }}>
          <path d={LOGO_PATH[s.logo as keyof typeof LOGO_PATH]} />
        </svg>
      )}
    </span>
  );
}

/** Tem gian: logo nền tảng + ký hiệu mono, nền nhạt theo nền tảng. */
export function ShopTag({ platform, name, code }: { platform: string; name: string; code?: string | null }) {
  const s = platformStyle(platform);
  return (
    <span className="shoptag" style={{ background: s.tint, color: s.ink }} title={`${s.label} · ${name}`}>
      <PlatformLogo platform={platform} size={14} />
      <span className="mono">{shopCode(platform, name, code)}</span>
    </span>
  );
}
