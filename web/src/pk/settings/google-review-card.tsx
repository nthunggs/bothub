// Cài đặt chung của gian Google: "Xử lý đánh giá Google" (luật số sao, giọng văn AI, công tắc tự gửi) và "Xin đánh giá" (link, mã QR để in).
// Khớp src/inbox/google-review-settings.ts. Mặc định tắt hết; tự gửi lên Google cần bật riêng.
import { Alert, Button, Card, Checkbox, Input, QRCode, Select } from 'antd';
import { Copy, DownloadSimple } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { App as AntApp } from 'antd';
import { useApi } from '../../api';
import { useSettings } from './settings-context';
import type { GoogleReviewAction, GoogleReviewValue } from './types';

const TONE_MAX = 600;
const ACTIONS: { value: GoogleReviewAction; label: string }[] = [
  { value: 'auto', label: 'AI soạn và tự gửi' },
  { value: 'draft', label: 'AI soạn nháp, chờ duyệt' },
  { value: 'alert', label: 'AI soạn nháp và báo gấp' },
  { value: 'none', label: 'Không làm gì' },
];
const STARS = [5, 4, 3, 2, 1] as const;

function ReviewLink({ pageId, pageName }: { pageId: number; pageName: string }) {
  const { message } = AntApp.useApp();
  const res = useApi<{ review_url: string | null; maps_url: string | null }>(`/channels/google/pages/${pageId}/review-link`);
  const box = useRef<HTMLDivElement>(null);
  const url = res.data?.review_url ?? null;
  const copy = (): void => {
    if (!url) return;
    navigator.clipboard.writeText(url).then(() => void message.success('Đã chép link viết đánh giá'), () => void message.error('Trình duyệt không cho chép, bôi đen link để chép'));
  };
  const download = (): void => {
    const canvas = box.current?.querySelector('canvas');
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `ma-qr-danh-gia-${pageName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'google'}.png`;
    a.click();
  };
  return (
    <Card className="pk-set-card" title="Xin đánh giá" variant="borderless">
      {res.loading && <div className="pk-set-row-desc">Đang lấy link…</div>}
      {res.error && <Alert type="error" showIcon message={res.error} />}
      {res.data && !url && <Alert type="warning" showIcon message="Google chưa trả link viết đánh giá cho địa điểm này (địa điểm chưa xác minh hoặc chưa nối lại Google)." />}
      {url && (
        <div className="pk-set-greview-link">
          <div ref={box} className="pk-set-greview-qr"><QRCode value={url} size={168} type="canvas" bordered={false} /></div>
          <div className="pk-set-greview-link-main">
            <div className="pk-set-row-desc">Gửi link này cho khách vừa mua xong và hài lòng, hoặc in mã QR đặt ở quầy, trên hoá đơn. Khách chưa hài lòng thì hỏi và xử lý trước, đừng vội xin đánh giá.</div>
            <Input readOnly value={url} onFocus={(e) => e.target.select()} />
            <span className="pk-set-greview-btns">
              <Button icon={<Copy size={16} />} onClick={copy}>Chép link</Button>
              <Button icon={<DownloadSimple size={16} />} onClick={download}>Tải mã QR (PNG)</Button>
              {res.data?.maps_url && <Button href={res.data.maps_url} target="_blank" rel="noopener noreferrer">Xem trên Google Maps</Button>}
            </span>
          </div>
        </div>
      )}
    </Card>
  );
}

export function GoogleReviewCard() {
  const { bundle, save, can, pageId } = useSettings();
  const cur = bundle.values.google_review;
  const [v, setV] = useState<GoogleReviewValue>(cur);
  const [saving, setSaving] = useState(false);
  useEffect(() => setV(cur), [cur]);
  const editable = can('google_review');
  const dirty = JSON.stringify({ ...v, tone: v.tone.trim() }) !== JSON.stringify(cur);
  const setAction = (n: number, a: GoogleReviewAction): void => setV({ ...v, actions: { ...v.actions, [`s${n}`]: a } });
  const anyAuto = STARS.some((n) => v.actions[`s${n}`] === 'auto');

  const onSave = async (): Promise<void> => {
    setSaving(true);
    await save({ google_review: { ...v, tone: v.tone.trim() } });
    setSaving(false);
  };

  return (
    <>
      <Card className="pk-set-card" title="Xử lý đánh giá Google" variant="borderless">
        <div className="pk-set-prc">
          <div className="pk-set-row-desc">
            Mỗi đánh giá Google mới về hộp thư như một hội thoại và vào "Chờ nhân viên". Nhân viên trả lời ở ô soạn là đăng câu trả lời công khai lên Google.
            Nút "AI soạn trả lời" trong khung chat luôn dùng được. Phần dưới đây cho AI tự xử lý đánh giá mới theo số sao.
          </div>
          <Checkbox checked={v.enabled} disabled={!editable} onChange={(e) => setV({ ...v, enabled: e.target.checked })}>
            Bật xử lý tự động cho gian này: đánh giá mới được AI soạn câu trả lời theo số sao
          </Checkbox>
          <Checkbox checked={v.auto_send} disabled={!editable || !v.enabled} onChange={(e) => setV({ ...v, auto_send: e.target.checked })}>
            Cho phép tự gửi lên Google ở các mức "AI soạn và tự gửi"
          </Checkbox>
          <div className="pk-set-row-desc">Chưa tích ô tự gửi thì mức "AI soạn và tự gửi" chỉ soạn nháp chờ duyệt. Câu trả lời tự gửi hiện công khai ngay trên Google.</div>

          <div className="pk-set-prc-head">Việc cho từng mức sao</div>
          <div className="pk-set-greview-stars">
            {STARS.map((n) => (
              <label key={n} className="pk-set-greview-star">
                <span>{'★'.repeat(n)}{'☆'.repeat(5 - n)}</span>
                <Select style={{ width: 230 }} value={v.actions[`s${n}`]} disabled={!editable || !v.enabled} options={ACTIONS} onChange={(a) => setAction(n, a)} />
              </label>
            ))}
          </div>
          <div className="pk-set-row-desc">"Báo gấp": hội thoại nổi lên đầu kèm dòng báo, và gửi tin Lark cảnh báo nếu Quản trị đã cài ở Cài đặt bot. Đánh giá đã có câu trả lời thì bỏ qua.</div>
          {v.enabled && v.auto_send && anyAuto && <Alert type="warning" showIcon message="AI sẽ tự đăng câu trả lời công khai cho các mức sao để Tự gửi. Nên thử vài đánh giá ở chế độ nháp trước khi bật." />}

          <div className="pk-set-prc-head">Giọng văn và quy tắc riêng cho AI</div>
          <Input.TextArea
            value={v.tone} maxLength={TONE_MAX} showCount autoSize={{ minRows: 3, maxRows: 8 }} disabled={!editable}
            placeholder={'Ví dụ: xưng "shop", gọi khách là "bạn". Mời khách chưa hài lòng nhắn fanpage của shop. Không nhắc giá, không hứa ngày hàng về.'}
            onChange={(e) => setV({ ...v, tone: e.target.value })}
          />
          <div className="pk-set-row-desc">Để trống thì AI xưng "chúng tôi", lịch sự, 1–3 câu. AI không bịa giá, chương trình hay chính sách.</div>
          <div className="pk-set-prc-foot">
            {!editable && <span className="pk-set-row-desc">Chỉ Quản trị sửa được mục này.</span>}
            <Button type="primary" disabled={!editable || !dirty} loading={saving} onClick={() => void onSave()}>Lưu</Button>
          </div>
        </div>
      </Card>
      <ReviewLink pageId={pageId} pageName={bundle.page.name} />
    </>
  );
}

