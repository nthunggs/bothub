// Cài đặt gian WhatsApp: "Chuyển tin về Lark và tự dịch". Khớp src/inbox/lark-forward/settings.ts. Mặc định tắt.
import { Alert, Button, Card, Input, Select, Switch } from 'antd';
import { useEffect, useState } from 'react';
import { OptionRow } from './option-row';
import { useSettings } from './settings-context';
import type { LarkForwardValue } from './types';

/** Khớp FORWARD_LANGS ở máy chủ */
const LANGS: { value: LarkForwardValue['default_lang']; label: string }[] = [
  { value: 'en', label: 'Tiếng Anh' },
  { value: 'zh', label: 'Tiếng Trung' },
  { value: 'ja', label: 'Tiếng Nhật' },
  { value: 'ko', label: 'Tiếng Hàn' },
  { value: 'th', label: 'Tiếng Thái' },
  { value: 'id', label: 'Tiếng Indonesia' },
  { value: 'ms', label: 'Tiếng Mã Lai' },
  { value: 'fr', label: 'Tiếng Pháp' },
  { value: 'de', label: 'Tiếng Đức' },
  { value: 'es', label: 'Tiếng Tây Ban Nha' },
  { value: 'ru', label: 'Tiếng Nga' },
  { value: 'ar', label: 'Tiếng Ả Rập' },
];
const OPEN_ID_RE = /^ou_[A-Za-z0-9_-]{4,60}$/;

export function LarkForwardCard() {
  const { bundle, save, can } = useSettings();
  const cur = bundle.values.lark_forward;
  const norm = (x: LarkForwardValue): LarkForwardValue => ({ ...x, translate_quality: x.translate_quality ?? 'fast', tone: x.tone ?? '' });
  const [v, setV] = useState<LarkForwardValue>(norm(cur));
  const [saving, setSaving] = useState(false);
  useEffect(() => setV(norm(cur)), [cur]);
  const editable = can('lark_forward');
  const openId = v.recipient_open_id.trim();
  const idBad = openId !== '' && !OPEN_ID_RE.test(openId);
  const needId = v.enabled && openId === '';
  const dirty = JSON.stringify({ ...v, recipient_open_id: openId, tone: (v.tone ?? '').trim() }) !== JSON.stringify(norm(cur));

  const onSave = async (): Promise<void> => {
    setSaving(true);
    await save({ lark_forward: { ...v, recipient_open_id: openId, tone: (v.tone ?? '').trim() } });
    setSaving(false);
  };

  return (
    <Card className="pk-set-card" title="Chuyển tin về Lark và tự dịch" variant="borderless">
      <div className="pk-set-prc">
        <div className="pk-set-row-desc">
          Khi bật, mỗi tin khách mới nhắn tới gian này được gửi vào chat riêng của người nhận trên Lark, kèm bản dịch tiếng Việt. Người nhận trả lời bằng tiếng Việt ngay trong Lark
          (reply đúng tin của khách), botHub dịch sang ngôn ngữ của khách và gửi lại qua WhatsApp. Chỉ chuyển tin khách nhắn tới sau khi bật, không chuyển tin cũ.
        </div>
        <OptionRow
          title="Chuyển tin về Lark và tự dịch"
          desc="Tắt thì không có tin nào rời botHub."
          control={<Switch checked={v.enabled} disabled={!editable} onChange={(enabled) => setV({ ...v, enabled })} />}
        />
        <OptionRow
          title="Người nhận trên Lark (open_id)"
          desc="Mã người dùng Lark dạng ou_…, do người quản lý ứng dụng Lark của botHub cung cấp. Chỉ tin nhắn riêng từ đúng người này được gửi sang WhatsApp."
          control={<Input style={{ width: 280 }} value={v.recipient_open_id} maxLength={64} placeholder="ou_xxxxxxxx" status={idBad || needId ? 'error' : undefined} disabled={!editable} onChange={(e) => setV({ ...v, recipient_open_id: e.target.value })} />}
        />
        <OptionRow
          title="Ngôn ngữ gửi mặc định"
          desc="Dùng khi chưa đoán được ngôn ngữ của khách. Bình thường botHub đoán theo các tin gần nhất của khách."
          control={<Select style={{ width: 200 }} value={v.default_lang} options={LANGS} disabled={!editable} onChange={(default_lang) => setV({ ...v, default_lang })} />}
        />
        <OptionRow
          title="Chất lượng dịch"
          desc="Nhanh dùng mô hình nền (rẻ, đủ cho tin ngắn). Chất lượng cao dùng mô hình dịch tốt hơn cho cả tin khách và câu trả lời, tốn chi phí hơn vài lần mỗi lượt dịch; mô hình cao lỗi thì tự dùng mô hình nền."
          control={<Select style={{ width: 200 }} value={v.translate_quality} options={[{ value: 'fast', label: 'Nhanh' }, { value: 'high', label: 'Chất lượng cao' }]} disabled={!editable} onChange={(translate_quality) => setV({ ...v, translate_quality })} />}
        />
        <OptionRow
          title="Văn phong câu gửi đi"
          desc="Mô tả ngắn giọng văn khi dịch câu trả lời gửi khách (tối đa 200 ký tự), ví dụ: Văn phong công việc (business), thân thiện. Để trống thì dịch trung tính. Chỉ là mô tả giọng văn, không phải lệnh."
          control={<Input style={{ width: 360 }} value={v.tone} maxLength={200} showCount disabled={!editable} onChange={(e) => setV({ ...v, tone: e.target.value })} />}
        />
        {idBad && <Alert type="error" showIcon message="open_id Lark không hợp lệ, phải dạng ou_…" />}
        {needId && !idBad && <Alert type="warning" showIcon message="Nhập người nhận Lark trước khi bật." />}
        <div className="pk-set-row-desc">
          Giới hạn: chỉ gian WhatsApp, chỉ tin chữ từ Lark gửi sang (ảnh, file chưa gửi được), chỉ trả lời tự do trong 24 giờ kể từ tin cuối của khách (gian WhatsApp quét mã QR không có giới hạn này).
          Tin nhóm WhatsApp không có. Cần ứng dụng Lark của botHub đã bật nhận sự kiện tin nhắn.
        </div>
        <div className="pk-set-prc-foot">
          {!editable && <span className="pk-set-row-desc">Chỉ Quản trị sửa được mục này.</span>}
          <Button type="primary" disabled={!editable || !dirty || idBad || needId} loading={saving} onClick={() => void onSave()}>Lưu</Button>
        </div>
      </div>
    </Card>
  );
}
