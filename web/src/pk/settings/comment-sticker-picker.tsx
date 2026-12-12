// Chọn nhãn dán cho thẻ "Trả lời bình luận khi nhắn riêng": kho nhãn dán Messenger của Meta, xem theo bộ.
// Cài đặt chỉ lưu mã nhãn dán và mã bộ; địa chỉ hình có hạn nên hỏi lại máy chủ mỗi lần mở (useStickerImages cho các nhãn dán đã chọn).
import { Modal, Spin } from 'antd';
import { X } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../api';
import { pageApi } from './settings-context';
import type { CommentReplySticker } from './types';

interface StickerRow { id: string; name: string; image_url: string }
interface PackRow { id: string; name: string; count: number; preview_url: string }
interface Catalog { packs: PackRow[]; pack: string | null; stickers: StickerRow[] }

/** Hình hiện tại của các nhãn dán đã chọn: mã nhãn dán → địa chỉ hình (hỏi theo từng bộ). */
export function useStickerImages(pageId: number, chosen: CommentReplySticker[]): Record<string, string> {
  const packs = useMemo(() => [...new Set(chosen.map((s) => s.pack))].sort().join(','), [chosen]);
  const [images, setImages] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!packs) return;
    let alive = true;
    void Promise.all(packs.split(',').map((p) => api<Catalog>(pageApi(pageId, `/comment-stickers?pack=${p}`)).catch(() => null))).then((all) => {
      if (!alive) return;
      const next: Record<string, string> = {};
      for (const c of all) for (const s of c?.stickers ?? []) next[s.id] = s.image_url;
      setImages(next);
    });
    return () => { alive = false; };
  }, [pageId, packs]);
  return images;
}

export function CommentStickerPicker({ pageId, open, chosen, max, onPick, onClose }: {
  pageId: number; open: boolean; chosen: CommentReplySticker[]; max: number; onPick: (s: CommentReplySticker) => void; onClose: () => void;
}) {
  const [pack, setPack] = useState<string | null>(null);
  const { data, loading, error } = useApi<Catalog>(open ? pageApi(pageId, `/comment-stickers${pack ? `?pack=${pack}` : ''}`) : null);
  // Hàng bộ giữ nguyên khi đổi bộ (lượt tải sau vẫn trả cùng danh sách)
  const [packs, setPacks] = useState<PackRow[]>([]);
  useEffect(() => { if (data?.packs.length) setPacks(data.packs); }, [data]);
  const active = data?.pack ?? pack;
  const full = chosen.length >= max;
  return (
    <Modal
      open={open} onCancel={onClose} footer={null} centered width={460} destroyOnHidden closeIcon={<X size={20} />}
      title="Chọn nhãn dán" className="pk-set-modal" classNames={{ mask: 'pk-set-mask' }}
    >
      {packs.length > 0 && (
        <div className="pk-set-stk-packs" role="tablist" aria-label="Bộ nhãn dán">
          {packs.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={p.id === active} className={`pk-set-stk-pack${p.id === active ? ' on' : ''}`} title={`${p.name} (${p.count})`} onClick={() => setPack(p.id)}>
              <img src={p.preview_url} alt={p.name} loading="lazy" referrerPolicy="no-referrer" />
            </button>
          ))}
        </div>
      )}
      <div className="pk-set-stk-grid" aria-busy={loading}>
        {error ? <div className="pk-set-stk-note">{error}</div>
          : !data ? <div className="pk-set-stk-note"><Spin size="small" /></div>
          : data.stickers.length === 0 ? <div className="pk-set-stk-note">Bộ này chưa có nhãn dán.</div>
          : data.stickers.map((s) => {
            const picked = chosen.some((c) => c.id === s.id);
            return (
              <button
                key={s.id} type="button" className={`pk-set-stk${picked ? ' on' : ''}`} disabled={picked || full || !active}
                title={picked ? 'Đã chọn' : s.name || 'Chọn nhãn dán này'} aria-label={`Chọn nhãn dán: ${s.name || s.id}`}
                onClick={() => active && onPick({ id: s.id, pack: active, name: s.name })}
              >
                <img src={s.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" />
              </button>
            );
          })}
      </div>
      <div className="pk-set-row-desc" style={{ marginTop: 8 }}>
        {full ? `Đã đủ ${max} nhãn dán. Gỡ bớt ở thẻ cài đặt rồi chọn tiếp.` : `Bấm để thêm vào danh sách (đang có ${chosen.length}/${max}). Xong thì đóng hộp này và bấm Lưu.`}
      </div>
    </Modal>
  );
}
