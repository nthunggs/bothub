// Trạng thái phiên WhatsApp quét mã do cầu nối báo về: cập nhật pages.connect_status; phiên rớt hẳn hoặc bị đăng xuất thì báo nhóm Lark (nếu đã cấu hình cảnh báo).
// Không ghi số điện thoại ra log hay vào tin cảnh báo.
import { one, query } from '../../db/index.js';
import { larkAlertConfigured, sendLarkAlert } from '../../lib/lark-alert.js';
import { loadLarkAlertState } from '../../lib/lark-alert-settings.js';
import { log } from '../../server/logger.js';

export const WA_QR_ACCOUNT_RE = /^wa_\d{5,20}$/;
export type WaQrStatusState = 'connected' | 'disconnected' | 'relink';

export interface WaQrStatus { account: string; state: WaQrStatusState }

/** Đọc phần `status` của sự kiện cầu nối; null = không phải sự kiện trạng thái hợp lệ. */
export function parseWaQrStatus(body: unknown): WaQrStatus | null {
  const s = (body as { status?: unknown } | null)?.status as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') return null;
  const account = typeof s.account === 'string' ? s.account : '';
  const state = s.state;
  if (!WA_QR_ACCOUNT_RE.test(account) || (state !== 'connected' && state !== 'disconnected' && state !== 'relink')) return null;
  return { account, state };
}

export async function applyWaQrStatus(s: WaQrStatus, alert: (text: string) => Promise<boolean> = defaultAlert): Promise<void> {
  const row = await one<{ id: number; name: string; before: string | null }>(
    `UPDATE pages p SET connect_status=$2
     FROM (SELECT id, connect_status AS before FROM pages WHERE channel_kind='whatsapp_qr' AND external_id=$1) old
     WHERE p.id = old.id RETURNING p.id, p.name, old.before`,
    [s.account, s.state === 'connected' ? 'connected' : 'disconnected'],
  );
  if (!row || s.state === 'connected' || row.before === 'disconnected') return;
  const why = s.state === 'relink' ? 'bị đăng xuất khỏi WhatsApp, cần quét mã QR lại' : 'mất kết nối quá vài phút (đang tự nối lại)';
  const ok = await alert(`[botHub] Gian WhatsApp quét mã "${row.name}" ${why}. Vào Kết nối › WhatsApp để xem.`).catch(() => false);
  if (!ok) log.warn({ page: Number(row.id) }, 'Không báo được Lark về phiên WhatsApp quét mã rớt');
}

async function defaultAlert(text: string): Promise<boolean> {
  const st = await loadLarkAlertState();
  return larkAlertConfigured(st.config) ? sendLarkAlert(st.config, text) : false;
}
