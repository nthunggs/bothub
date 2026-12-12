// Các tab của Cài đặt bot và cách đổi địa chỉ cũ (?muc= của bản 7 tab) sang tab mới, kèm thẻ cần cuộn tới (?phan=).

export type SettingsTab = 'bot' | 'bao-cao' | 'nhat-ky';

export const SETTINGS_TABS: { key: SettingsTab; label: string }[] = [
  { key: 'bot', label: 'Bot' },
  { key: 'bao-cao', label: 'Cảnh báo và báo cáo' },
  { key: 'nhat-ky', label: 'Nhật ký thao tác' },
];

/** Mã tab cũ → tab mới và thẻ trong tab đó (mã thẻ là id của thẻ trên trang) */
const LEGACY: Record<string, { tab: SettingsTab; part?: string }> = {
  'cach-lam': { tab: 'bot' },
  'ly-do': { tab: 'bao-cao', part: 'ly-do' },
  'canh-bao': { tab: 'bao-cao', part: 'canh-bao-lark' },
};

/** Mã tab của phần AI đã chuyển sang Cài đặt › Agent AI, kèm thẻ cần cuộn tới ở đó */
export const AGENT_AI_OLD: Record<string, string | null> = { ai: null, 'tro-ly-soan': 'tro-ly-soan' };

const isTab = (v: string | null): v is SettingsTab => SETTINGS_TABS.some((t) => t.key === v);

/**
 * Đọc ?muc= và ?phan=: tab đang mở, thẻ cần cuộn tới, và có cần sửa địa chỉ không (mã cũ thì sửa sang mã mới).
 * Mã lạ hoặc trống thì mở tab đầu.
 */
export function resolveSettingsTab(muc: string | null, phan: string | null): { tab: SettingsTab; part: string | null; legacy: boolean } {
  if (isTab(muc)) return { tab: muc, part: phan, legacy: false };
  const old = muc ? LEGACY[muc] : undefined;
  if (old) return { tab: old.tab, part: old.part ?? null, legacy: true };
  return { tab: 'bot', part: null, legacy: false };
}
