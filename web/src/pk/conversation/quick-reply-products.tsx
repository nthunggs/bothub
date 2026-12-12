// Mẫu trả lời nhanh có sản phẩm: sau tin chữ của mẫu, gửi thẻ sản phẩm bằng đúng đường "Gửi sản phẩm" có sẵn.
// Máy chủ tra lại danh mục lúc gửi: sản phẩm không còn bán hoặc đã ẩn bị bỏ qua, nhân viên được báo tên; phần chữ vẫn gửi.
import { Package, X } from '@phosphor-icons/react';
import { api, errMsg } from '../../api';
import type { QuickReply } from '../../pages/inbox/quick-reply-utils';

interface Resolved { variant_ids: string[]; skipped: string[]; blocked: string | null }
interface Notify { warning: (m: string) => void; error: (m: string) => void }

/** Gửi sản phẩm của mẫu vào hội thoại (gọi sau khi tin chữ đã gửi xong). Không ném lỗi: báo cho nhân viên qua `notify`. */
export async function sendQuickReplyProducts(convId: number, replyId: number, notify: Notify): Promise<boolean> {
  try {
    const r = await api<Resolved>(`/inbox/quick-replies/${replyId}/products?conversation_id=${convId}`);
    if (r.blocked) {
      notify.warning(`Đã gửi phần chữ, chưa gửi sản phẩm của mẫu: ${r.blocked}`);
      return false;
    }
    if (r.skipped.length) notify.warning(`Đã bỏ qua sản phẩm không còn bán hoặc đã ẩn: ${r.skipped.join(', ')}`);
    if (r.variant_ids.length === 0) return false;
    await api(`/pk/conversation/conversations/${convId}/products/send`, { method: 'POST', body: { variant_ids: r.variant_ids, idempotency_key: crypto.randomUUID() } });
    return true;
  } catch (e) {
    notify.error(`Đã gửi phần chữ, nhưng chưa gửi được sản phẩm của mẫu: ${errMsg(e)}`);
    return false;
  }
}

/** Dải báo "sẽ gửi kèm sản phẩm của mẫu" phía trên ô soạn; bấm X thì chỉ gửi chữ */
export function QuickProductsStrip({ reply, onRemove, disabled }: { reply: QuickReply; onRemove: () => void; disabled?: boolean }) {
  const n = reply.products?.length ?? 0;
  return (
    <div className="pk-qr-products" role="status">
      <Package size={16} />
      <span className="pk-clip">Gửi kèm {n} sản phẩm của mẫu /{reply.shortcut} sau tin chữ</span>
      <button type="button" aria-label="Không gửi kèm sản phẩm" disabled={disabled} onClick={onRemove}><X size={14} /></button>
    </div>
  );
}
