// Hộp chọn nhãn dán ở ô soạn (hộp thư Messenger): tìm theo từ khoá hoặc chọn theo bộ trong kho nhãn dán của Meta.
// Bấm một nhãn dán là gửi ngay cho khách. Ảnh lấy thẳng từ máy chủ ảnh của Facebook.
import { App, Input, Spin } from 'antd';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { api, errMsg } from '../../api';

interface StickerItem {
  id: string;
  name: string;
  image_url: string;
}
interface StickerPack {
  id: string;
  name: string;
  count: number;
  preview_url: string;
}
/** Kho nhãn dán theo kênh. messenger: ô tìm ra từng nhãn dán; zalo_oa: ô tìm lọc tên bộ; shopee: chỉ chọn theo bộ */
export type StickerKind = 'messenger' | 'zalo_oa' | 'shopee';
interface StickerData {
  /** messenger: tìm được từng nhãn dán theo từ khoá; zalo_oa: từ khoá lọc tên bộ */
  kind: StickerKind;
  packs: StickerPack[];
  pack: string | null;
  stickers: StickerItem[];
}

/** Bộ nhân viên dùng lần trước, nhớ riêng từng kênh trên trình duyệt này: lần sau mở hộp chọn là vào thẳng bộ đó. */
const lastPackKey = (kind: StickerKind): string => `pk-sticker-pack:${kind}`;
function readLastPack(kind: StickerKind): string | null {
  try {
    const v = localStorage.getItem(lastPackKey(kind));
    return v && /^[a-z0-9_]{3,60}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}
function saveLastPack(kind: StickerKind, pack: string | null): void {
  if (!pack) return;
  try {
    localStorage.setItem(lastPackKey(kind), pack);
  } catch {
    // Trình duyệt chặn lưu: chỉ mất phần nhớ bộ, hộp chọn vẫn dùng được
  }
}

export function StickerPicker({ convId, kind, onSent }: { convId: number; kind: StickerKind; onSent: () => void }) {
  const zalo = kind === 'zalo_oa';
  const canSearch = kind !== 'shopee';
  const { message } = App.useApp();
  const [q, setQ] = useState('');
  const [pack, setPack] = useState<string | null>(() => readLastPack(kind));
  const packsRef = useRef<HTMLDivElement>(null);
  // Danh sách bộ giữ lại khi đang tìm theo từ khoá, để xoá chữ tìm là thấy lại ngay
  const [packs, setPacks] = useState<StickerPack[]>([]);
  const [data, setData] = useState<StickerData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState<string | null>(null);
  const sendKey = useRef(crypto.randomUUID());
  const term = q.trim();
  const searching = canSearch && (zalo ? term.length >= 1 : term.length >= 2);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    // Đang gõ thì chờ ngừng gõ rồi mới hỏi máy chủ
    const t = setTimeout(() => {
      const params = new URLSearchParams({ ...(searching ? { q: term } : {}), ...(pack && (zalo || !searching) ? { pack } : {}) });
      api<StickerData>(`/inbox/conversations/${convId}/stickers?${params.toString()}`)
        .then((r) => {
          if (stale) return;
          setData(r);
          setError(null);
          if (r.packs.length && !searching) setPacks(r.packs);
        })
        .catch((e: unknown) => { if (!stale) setError(errMsg(e)); })
        .finally(() => { if (!stale) setLoading(false); });
    }, searching ? 300 : 0);
    return () => { stale = true; clearTimeout(t); };
  }, [convId, term, searching, pack, zalo]);

  const send = async (s: StickerItem): Promise<void> => {
    if (sending) return;
    setSending(s.id);
    try {
      await api(`/inbox/conversations/${convId}/reply-sticker`, { method: 'POST', body: { sticker_id: s.id, sticker_url: s.image_url, client_key: sendKey.current } });
      sendKey.current = crypto.randomUUID();
      if (!searching || zalo) saveLastPack(kind, data?.pack ?? pack);
      onSent();
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setSending(null);
    }
  };

  const activePack = data?.pack ?? pack;
  // Đang tìm: Zalo trả các bộ khớp tên, Messenger trả thẳng nhãn dán (không có hàng bộ)
  const shownPacks = searching ? data?.packs ?? [] : packs;
  // Bộ đang chọn (kể cả bộ nhớ từ lần trước) luôn nằm trong tầm nhìn của hàng bộ
  useEffect(() => {
    packsRef.current?.querySelector('.pk-sticker-pack.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [activePack, shownPacks.length]);
  return (
    <div className="pk-stickers">
      {canSearch && <Input autoFocus allowClear value={q} maxLength={60} prefix={<MagnifyingGlass size={14} />} placeholder={zalo ? 'Tìm bộ nhãn dán theo tên: Zapy, mèo, thỏ…' : 'Tìm nhãn dán: cảm ơn, ok, yêu…'} onChange={(e) => setQ(e.target.value)} />}
      {shownPacks.length > 0 && (
        <div className="pk-sticker-packs" role="tablist" aria-label="Bộ nhãn dán" ref={packsRef}>
          {shownPacks.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={p.id === activePack} className={`pk-sticker-pack${p.id === activePack ? ' on' : ''}`} title={`${p.name} (${p.count})`} onClick={() => { setPack(p.id); saveLastPack(kind, p.id); }}>
              <img src={p.preview_url} alt={p.name} loading="lazy" referrerPolicy="no-referrer" />
            </button>
          ))}
        </div>
      )}
      <div className="pk-sticker-grid" aria-busy={loading}>
        {error ? <div className="pk-sticker-note">{error}</div>
          : loading && !data ? <div className="pk-sticker-note"><Spin size="small" /></div>
          : (data?.stickers.length ?? 0) === 0 ? <div className="pk-sticker-note">{loading ? <Spin size="small" /> : searching ? (zalo ? 'Không có bộ nào khớp tên, thử từ khác.' : 'Không có nhãn dán nào khớp, thử từ khác.') : 'Bộ này chưa có nhãn dán.'}</div>
          : data!.stickers.map((s) => (
            <button key={s.id} type="button" className="pk-sticker" title={s.name || 'Gửi nhãn dán'} aria-label={`Gửi nhãn dán: ${s.name || s.id}`} disabled={sending !== null} onClick={() => void send(s)}>
              {sending === s.id ? <Spin size="small" /> : <img src={s.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" />}
            </button>
          ))}
      </div>
      <div className="pk-sticker-foot">Bấm một nhãn dán là gửi ngay cho khách.</div>
    </div>
  );
}
