import { describe, expect, it } from 'vitest';
import { AGENT_AI_OLD, resolveSettingsTab, SETTINGS_TABS } from '../web/src/pk/bot/settings-sections';

describe('tab của Cài đặt bot', () => {
  it('ba tab theo việc cần làm, phần AI nằm ở Cài đặt › Agent AI', () => {
    expect(SETTINGS_TABS.map((t) => t.label)).toEqual(['Bot', 'Cảnh báo và báo cáo', 'Nhật ký thao tác']);
    expect(AGENT_AI_OLD).toEqual({ ai: null, 'tro-ly-soan': 'tro-ly-soan' });
  });

  it('mã tab mới mở đúng tab, giữ thẻ cần cuộn tới', () => {
    expect(resolveSettingsTab('bot', null)).toEqual({ tab: 'bot', part: null, legacy: false });
    expect(resolveSettingsTab('bao-cao', 'ly-do')).toEqual({ tab: 'bao-cao', part: 'ly-do', legacy: false });
  });

  it('địa chỉ cũ của bản 7 tab mở đúng tab mới và cuộn tới thẻ cũ', () => {
    for (const [old, tab, part] of [
      ['bot', 'bot', null],
      ['nhat-ky', 'nhat-ky', null],
      ['cach-lam', 'bot', null],
      ['ly-do', 'bao-cao', 'ly-do'],
      ['canh-bao', 'bao-cao', 'canh-bao-lark'],
    ] as const) {
      const r = resolveSettingsTab(old, null);
      expect([r.tab, r.part]).toEqual([tab, part]);
    }
    expect(resolveSettingsTab('ly-do', null).legacy).toBe(true);
  });

  it('mã lạ hoặc trống thì mở tab Bot', () => {
    expect(resolveSettingsTab(null, null).tab).toBe('bot');
    expect(resolveSettingsTab('khong-co', 'x')).toEqual({ tab: 'bot', part: null, legacy: false });
  });
});
