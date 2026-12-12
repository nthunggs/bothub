// Lượt tự chấm mỗi đêm (23:00 giờ Việt Nam): hiện lượt gần nhất; Quản trị đổi mức chấm. Chỉ chấm nội bộ, không gửi gì cho khách.
import { Alert, Button, InputNumber, Modal, Radio, Switch } from 'antd';
import { useState } from 'react';
import { api, errMsg, useApi } from '../../api';
import { useToast } from '../../components/toast';

export interface AutoSettings {
  enabled: boolean;
  mode: 'all' | 'sample';
  per_staff_day: number;
  max_per_night: number;
}
export interface AutoLast {
  day: string;
  mode: string;
  status: 'running' | 'paused' | 'done' | 'failed';
  eligible: number;
  planned: number;
  scored: number;
  ai_errors: number;
  cost_vnd: number;
  stop_reason: string | null;
  error: string | null;
  fail_summary?: { reasons: { reason: string }[] } | null;
}
interface AutoResponse {
  settings: AutoSettings;
  last: AutoLast | null;
  hour: number;
  can_edit: boolean;
}

const STOP: Record<string, string> = {
  het_han_muc: 'dừng vì hết hạn mức tiền AI của tháng',
  gioi_han_dem: 'dừng ở giới hạn số hội thoại mỗi đêm',
  ai_loi: 'AI lỗi, không chấm được hội thoại nào',
  cong_ai_loi: 'dừng vì cổng AI đang lỗi',
  thieu_mau: 'còn hội thoại chưa chấm được vì AI lỗi',
  khoi_dong_lai: 'máy chủ khởi động lại giữa chừng',
};

/** "Lượt tự chấm gần nhất: 08/12 23:00, 491 hội thoại, 9.800 đ" */
export function autoLastText(l: AutoLast, hour: number): string {
  const [y, m, d] = l.day.split('-');
  void y;
  const head = `Lượt tự chấm gần nhất: ${d}/${m} ${String(hour).padStart(2, '0')}:00, ${l.scored} hội thoại, ${Math.round(l.cost_vnd).toLocaleString('vi-VN')} đ`;
  const why = l.fail_summary?.reasons?.length ? `AI lỗi: ${l.fail_summary.reasons.slice(0, 2).map((x) => x.reason).join('; ')}` : '';
  if (l.status === 'paused') return `${head} (${[STOP[l.stop_reason ?? ''] ?? 'dừng giữa chừng', why].filter(Boolean).join('; ')}; sẽ chấm tiếp phần còn lại khi máy chủ khởi động lại hoặc đêm sau)`;
  const tail = l.status === 'failed' ? ` (lỗi: ${l.error ?? STOP[l.stop_reason ?? ''] ?? 'không rõ'})` : l.stop_reason ? ` (${[STOP[l.stop_reason] ?? l.stop_reason, why].filter(Boolean).join('; ')})` : '';
  return head + tail;
}

export function AutoCard() {
  const toast = useToast();
  const { data, reload } = useApi<AutoResponse>('/pk/scoring/auto');
  const [edit, setEdit] = useState<AutoSettings | null>(null);
  const [saving, setSaving] = useState(false);
  if (!data) return null;
  const { settings: s, last } = data;
  const save = async (): Promise<void> => {
    if (!edit) return;
    setSaving(true);
    try {
      await api('/pk/scoring/auto', { method: 'PUT', body: edit });
      setEdit(null);
      reload();
      toast('Đã lưu cài đặt chấm tự động', 'ok');
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setSaving(false);
    }
  };
  const modeText = s.mode === 'all' ? 'chấm toàn bộ hội thoại' : `mẫu ${s.per_staff_day} hội thoại mỗi người mỗi ngày`;
  return (
    <section className="pk-sc-card">
      <div className="pk-sc-card-head">
        <div>
          <div className="pk-sc-card-title">Tự chấm chất lượng mỗi đêm</div>
          <div className="pk-sc-card-desc">
            {s.enabled ? `Bật, lúc ${data.hour}:00 hằng ngày, ${modeText}. ` : 'Đang tắt. '}
            {last ? autoLastText(last, data.hour) : 'Chưa có lượt tự chấm nào.'}
          </div>
        </div>
        {data.can_edit && <Button onClick={() => setEdit({ ...s })}>Cài đặt</Button>}
      </div>
      <Modal title="Chấm chất lượng tự động" open={edit !== null} onCancel={() => setEdit(null)} onOk={() => void save()} okText="Lưu" cancelText="Đóng" confirmLoading={saving}>
        {edit && (
          <div className="pk-sc-confirm">
            <p>
              <Switch checked={edit.enabled} onChange={(v) => setEdit({ ...edit, enabled: v })} /> Bật chấm tự động lúc {data.hour}:00 mỗi đêm (chỉ chấm nội bộ, không gửi gì cho khách)
            </p>
            <Radio.Group value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value })}>
              <Radio value="all">Chấm toàn bộ (gộp 8-10 hội thoại một lượt gọi AI, rẻ hơn mỗi hội thoại)</Radio>
              <Radio value="sample">Chấm mẫu</Radio>
            </Radio.Group>
            <p style={{ marginTop: 12 }}>
              Mẫu mỗi người mỗi ngày: <InputNumber min={1} max={50} value={edit.per_staff_day} disabled={edit.mode !== 'sample'} onChange={(v) => setEdit({ ...edit, per_staff_day: Number(v ?? 3) })} />
            </p>
            <p>
              Giới hạn hội thoại mỗi đêm: <InputNumber min={10} max={5000} value={edit.max_per_night} onChange={(v) => setEdit({ ...edit, max_per_night: Number(v ?? 800) })} />
            </p>
            <Alert type="info" showIcon message="Chỉ lấy hội thoại nhân viên gửi từ botHub ít nhất 2 tin trong ngày. Tính vào hạn mức tiền AI của tháng; hết hạn mức thì dừng." />
          </div>
        )}
      </Modal>
    </section>
  );
}
