// Embedded Signup của WhatsApp ở chế độ dùng song song (Facebook JS SDK): nạp SDK, mở cửa sổ đăng nhập,
// gom `code` (từ FB.login) với waba_id, phone_number_id (từ sự kiện message của facebook.com) rồi trả về một lần.

export interface SignupResult {
  code: string;
  wabaId: string;
  phoneNumberId: string;
}

export type SignupMessage = { kind: 'finish'; wabaId: string; phoneNumberId: string } | { kind: 'cancel' } | { kind: 'error'; message: string };

export const FACEBOOK_ORIGINS: readonly string[] = ['https://www.facebook.com', 'https://web.facebook.com'];
/** Sự kiện hoàn tất: FINISH (số mới) và FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING (nối app điện thoại, dùng song song). */
const FINISH_EVENTS = new Set(['FINISH', 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING']);
const ID = /^\d{5,25}$/;

/** Đọc sự kiện từ cửa sổ Embedded Signup; chỉ nhận từ facebook.com, loại khác trả null. */
export function parseSignupMessage(origin: string, raw: unknown): SignupMessage | null {
  if (!FACEBOOK_ORIGINS.includes(origin)) return null;
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const m = data as { type?: unknown; event?: unknown; data?: { waba_id?: unknown; phone_number_id?: unknown; error_message?: unknown } };
  if (m.type !== 'WA_EMBEDDED_SIGNUP' || typeof m.event !== 'string') return null;
  if (FINISH_EVENTS.has(m.event)) {
    const waba = String(m.data?.waba_id ?? '');
    const phone = String(m.data?.phone_number_id ?? '');
    return ID.test(waba) && ID.test(phone) ? { kind: 'finish', wabaId: waba, phoneNumberId: phone } : { kind: 'error', message: 'Meta không trả số điện thoại đã nối' };
  }
  if (m.event === 'CANCEL') return { kind: 'cancel' };
  if (m.event === 'ERROR') return { kind: 'error', message: typeof m.data?.error_message === 'string' ? m.data.error_message : 'Meta báo lỗi khi nối' };
  return null;
}

interface FbLoginResponse {
  authResponse?: { code?: string } | null;
}
export interface FbSdk {
  init(o: { appId: string; cookie: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, o: Record<string, unknown>): void;
}
declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

let sdkLoading: Promise<FbSdk> | null = null;

/** Nạp Facebook JS SDK một lần. Gọi sớm (khi mở trang) để lúc bấm nút có thể mở cửa sổ ngay, trình duyệt không chặn popup. */
export function loadFacebookSdk(appId: string, version: string): Promise<FbSdk> {
  if (sdkLoading) return sdkLoading;
  sdkLoading = new Promise<FbSdk>((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, cookie: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.onerror = () => {
      sdkLoading = null;
      reject(new Error('Không tải được Facebook SDK (mạng hoặc bị chặn)'));
    };
    document.head.appendChild(s);
  });
  return sdkLoading;
}

const TIMEOUT_MS = 15 * 60_000;

/**
 * extras của FB.login cho nối song song với app WhatsApp Business trên điện thoại.
 * Theo tài liệu Meta "Onboarding WhatsApp Business app users": featureType 'whatsapp_business_app_onboarding' (bắt buộc từ v4 trở về trước),
 * sessionInfoVersion '3', setup {}. Phiên xin v2/v3 từ 15/10/2026 tự chạy như v4 nên giữ nguyên, không cần đổi.
 */
export const SIGNUP_EXTRAS = { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' } as const;

/**
 * Mở cửa sổ nối. Phải gọi thẳng từ lúc bấm nút (đồng bộ) vì FB.login mở popup.
 * Trả khi có đủ code lẫn id số điện thoại; huỷ hoặc lỗi thì từ chối với lời nhắn tiếng Việt.
 */
export function runEmbeddedSignup(fb: FbSdk, configId: string): Promise<SignupResult> {
  return new Promise<SignupResult>((resolve, reject) => {
    let code: string | null = null;
    let ids: { wabaId: string; phoneNumberId: string } | null = null;
    const done = (fn: () => void): void => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      fn();
    };
    const settle = (): void => {
      if (code && ids) {
        const r = { code, ...ids };
        done(() => resolve(r));
      }
    };
    const onMessage = (ev: MessageEvent): void => {
      const m = parseSignupMessage(ev.origin, ev.data);
      if (!m) return;
      if (m.kind === 'finish') {
        ids = { wabaId: m.wabaId, phoneNumberId: m.phoneNumberId };
        settle();
      } else if (m.kind === 'cancel') done(() => reject(new Error('Đã huỷ nối WhatsApp')));
      else done(() => reject(new Error(m.message)));
    };
    const timer = setTimeout(() => done(() => reject(new Error('Quá thời gian chờ, thử nối lại'))), TIMEOUT_MS);
    window.addEventListener('message', onMessage);
    fb.login(
      (r) => {
        const c = r.authResponse?.code;
        if (!c) done(() => reject(new Error('Đã huỷ nối WhatsApp')));
        else {
          code = c;
          settle();
        }
      },
      { config_id: configId, response_type: 'code', override_default_response_type: true, extras: SIGNUP_EXTRAS },
    );
  });
}
