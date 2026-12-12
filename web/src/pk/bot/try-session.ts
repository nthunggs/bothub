// Phiên thử bot dùng chung cho màn Thử bot và khung thử bên phải Sổ tay: giữ các câu đã thử, chế độ bot, loại tin,
// trạng thái giỏ và đơn nháp (chuỗi có chữ ký do máy chủ trả). Chỉ gọi POST /try, không gửi gì cho khách, không ghi đơn.
import { useCallback, useEffect, useState } from 'react';
import { api, errMsg } from '../../api';
import type { TryResult } from '../../types';
import type { TryImage } from './try-image';

/** Thẻ sản phẩm hoặc ảnh khách gửi trong một lượt thử */
export interface TryExtra {
  card?: { product_id: string; title: string };
  /** Thẻ sản phẩm danh mục Messenger/Instagram (tên, giá, mã của gian) */
  sharedCard?: { title: string; price?: string; retailer_id?: string };
  image?: TryImage;
}

export interface TryTurn {
  text: string;
  /** Lượt này khách gửi thẻ sản phẩm (tên) hoặc ảnh (xem trước) */
  extra?: { cardTitle?: string; preview?: string };
  result?: TryResult;
  error?: string;
}

export type TryMode = 'order' | 'classic';
export type TrySource = 'inbox' | 'comment';
/** Thử bot trả lời ngôn ngữ nào: theo Cài đặt › Translator (mặc định), hoặc coi như đã bật / tắt để thử, không đổi cài đặt thật */
export type TryLang = 'setting' | 'on' | 'off';

/** Số câu (khách + bot) gửi kèm làm ngữ cảnh, khớp TRY_HISTORY_MAX ở máy chủ */
export const TRY_HISTORY_MAX = 10;

/** Câu khách hỏi mẫu, chung cho mọi ngành hàng */
export const TRY_SUGGESTED = [
  'Sản phẩm này còn hàng không shop?',
  'Cho mình hỏi giá bao nhiêu?',
  'Ship về Đà Nẵng mấy ngày vậy?',
  'Shop ở đâu, mấy giờ mở cửa?',
  'Mình muốn đặt 1 cái',
  'Đơn của mình tới đâu rồi?',
];

export function useTrySession({ botId, pageId, orderDefault }: { botId: number | null; pageId?: number; orderDefault: boolean }) {
  const [source, setSource] = useState<TrySource>('inbox');
  const [mode, setModeRaw] = useState<TryMode>(orderDefault ? 'order' : 'classic');
  const [turns, setTurns] = useState<TryTurn[]>([]);
  const [dryState, setDryState] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<TryLang>('setting');

  const reset = useCallback((): void => {
    setTurns([]);
    setDryState(null);
  }, []);
  // Đổi bot, gian hay chế độ mặc định: bắt đầu cuộc thử mới
  useEffect(() => {
    setModeRaw(orderDefault ? 'order' : 'classic');
    setTurns([]);
    setDryState(null);
  }, [botId, pageId, orderDefault]);

  /** Đổi loại bot thì bắt đầu cuộc thử mới (giỏ của bot mới không dùng cho bot cũ) */
  const setMode = (m: TryMode): void => {
    setModeRaw(m);
    reset();
  };

  /** Lời khách của một lượt đã thử, để bot nhớ ở các câu sau: thẻ thì dòng mô tả máy chủ trả, ảnh thì ghi "khách gửi ảnh" */
  const said = (t: TryTurn): string =>
    t.result?.card_text ?? (t.extra?.preview ? `(khách gửi ảnh)${t.text ? ` ${t.text}` : ''}` : t.extra?.cardTitle ? `Khách gửi thẻ sản phẩm: ${t.extra.cardTitle}` : t.text);

  const send = async (msg: string, extra?: TryExtra): Promise<boolean> => {
    const clean = msg.trim();
    if ((!clean && !extra) || !botId || busy) return false;
    setBusy(true);
    const idx = turns.length;
    const history = turns
      .flatMap((t) => [{ from: 'customer' as const, text: said(t) }, ...(t.result?.draft ? [{ from: 'bot' as const, text: t.result.draft }] : [])])
      .slice(-TRY_HISTORY_MAX);
    setTurns((t) => [...t, { text: clean, ...(extra ? { extra: { cardTitle: extra.card?.title ?? extra.sharedCard?.title, preview: extra.image?.preview } } : {}) }]);
    try {
      const result = await api<TryResult>('/try', {
        method: 'POST',
        body: {
          bot_id: Number(botId), page_id: pageId === undefined ? undefined : Number(pageId), source, text: clean, mode,
          history,
          ...(extra?.card ? { card: { product_id: extra.card.product_id } } : {}),
          ...(extra?.sharedCard ? { shared_card: extra.sharedCard } : {}),
          ...(extra?.image ? { image: { media_type: extra.image.media_type, data: extra.image.data } } : {}),
          ...(mode === 'order' ? { state: dryState } : {}),
          ...(mode === 'order' && lang !== 'setting' ? { reply_in_customer_language: lang === 'on' } : {}),
        },
      });
      if (result.state) setDryState(result.state);
      setTurns((t) => t.map((x, i) => (i === idx ? { ...x, result } : x)));
    } catch (e) {
      setTurns((t) => t.map((x, i) => (i === idx ? { ...x, error: errMsg(e) } : x)));
    } finally {
      setBusy(false);
    }
    return true;
  };

  const last = [...turns].reverse().find((t) => t.result)?.result;
  /** Số câu bot sẽ nhớ ở lần gửi tới */
  const memory = Math.min(TRY_HISTORY_MAX, turns.reduce((n, t) => n + 1 + (t.result?.draft ? 1 : 0), 0));

  return { lang, setLang, source, setSource, mode, setMode, turns, busy, send, reset, last, summary: mode === 'order' ? last?.summary : undefined, memory };
}
