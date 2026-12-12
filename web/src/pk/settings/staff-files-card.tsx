// Thẻ "Ảnh và tệp trên máy chủ": ảnh và tệp nhân viên gửi không giữ trên máy chủ, công tắc theo từng nền tảng (chỉ Quản trị), dùng chung cho mọi gian.
// Mỗi ngày lúc 00:00 máy chủ đổi tệp sang bản nền tảng đang lưu rồi xoá tệp của mình; bật giữa ngày thì lượt đầu là 00:00 kế tiếp.
import { App as AntApp, Card, Switch } from 'antd';
import { Broom } from '@phosphor-icons/react';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { Group, OptionRow } from './option-row';
import { useSettings } from './settings-context';

type Source = 'facebook' | 'zalo_oa' | 'shopee' | 'tiktok_shop';
const SOURCES: { key: Source; name: string; what: string }[] = [
  { key: 'facebook', name: 'Facebook Messenger', what: 'Ảnh và tệp (PDF, Word, Excel, PowerPoint, văn bản)' },
  { key: 'zalo_oa', name: 'Zalo OA', what: 'Ảnh' },
  { key: 'shopee', name: 'Shopee', what: 'Ảnh' },
  { key: 'tiktok_shop', name: 'TikTok Shop', what: 'Ảnh' },
];

interface LastRun { day?: string; at?: string; converted?: number; kept?: Record<string, number>; skipped?: boolean }
interface Settings { platform_file_sweep?: { sources?: string[] }; platform_image_sweep_last_run?: LastRun }

/** "Lượt gần nhất: 00:02 10/12, đã chuyển 69 tệp, giữ lại 29"; chưa chạy lượt nào thì null. */
function lastRunText(r: LastRun | undefined): string | null {
  if (!r?.at || typeof r.converted !== 'number') return null;
  const d = new Date(r.at);
  if (Number.isNaN(d.getTime())) return null;
  const two = (n: number): string => String(n).padStart(2, '0');
  const kept = Object.values(r.kept ?? {}).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
  return `Lượt gần nhất: ${two(d.getHours())}:${two(d.getMinutes())} ${two(d.getDate())}/${two(d.getMonth() + 1)}, đã chuyển ${r.converted} tệp${kept ? `, giữ lại ${kept} tệp vì nền tảng chưa trả địa chỉ hoặc kênh chưa bật` : ''}`;
}

export function StaffFilesCard() {
  const { can } = useSettings();
  const { message, modal } = AntApp.useApp();
  const res = useApi<{ settings: Settings }>('/settings');
  const [busy, setBusy] = useState<Source | null>(null);
  const saved = res.data?.settings.platform_file_sweep;
  // Vai không được xem cài đặt hệ thống thì máy chủ không trả mục này: không vẽ thẻ
  if (!saved) return null;
  const on = new Set(saved.sources ?? []);
  const editable = can();

  const save = async (src: Source, val: boolean): Promise<void> => {
    setBusy(src);
    try {
      const sources = SOURCES.map((s) => s.key).filter((k) => (k === src ? val : on.has(k)));
      await api('/settings', { method: 'PUT', body: { platform_file_sweep: { sources } } });
      message.success(val ? 'Đã bật. Lượt dọn đầu tiên chạy lúc 00:00' : 'Đã tắt. Tệp gửi từ nay được giữ trên máy chủ');
      res.reload();
    } catch (e) {
      message.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const toggle = (s: (typeof SOURCES)[number], val: boolean): void => {
    if (!val) return void save(s.key, false);
    modal.confirm({
      title: `Bật dọn tệp cho ${s.name}?`,
      content: 'Từ 00:00, ảnh và tệp nhân viên đã gửi ở kênh này được đổi sang bản nền tảng đang lưu, rồi xoá khỏi máy chủ. Tệp đã xoá không lấy lại được từ máy chủ này.',
      okText: 'Bật',
      cancelText: 'Thôi',
      onOk: () => save(s.key, true),
    });
  };

  return (
    <Card className="pk-set-card" title="Ảnh và tệp trên máy chủ" variant="borderless">
      <Group
        icon={<Broom size={20} />}
        title="Không giữ ảnh, tệp nhân viên gửi trên máy chủ"
        note={lastRunText(res.data?.settings.platform_image_sweep_last_run) ?? undefined}
      >
        <div className="pk-set-row-desc" style={{ paddingBottom: 4 }}>
          Mỗi ngày lúc 00:00 (giờ Việt Nam), ảnh và tệp của tin đã gửi xong được đổi sang bản nền tảng đang lưu, rồi xoá khỏi máy chủ. Khung chat vẫn hiện ảnh và mở được tệp. Tệp nào nền tảng không trả địa chỉ thì giữ lại. Áp dụng cho mọi gian của nền tảng được bật; kênh chưa có trong danh sách thì tệp vẫn nằm trên máy chủ.
        </div>
        {SOURCES.map((s) => (
          <OptionRow
            key={s.key}
            title={s.name}
            desc={s.what}
            control={<Switch checked={on.has(s.key)} disabled={!editable} loading={busy === s.key} onChange={(v) => toggle(s, v)} />}
          />
        ))}
      </Group>
    </Card>
  );
}
