// Ô soạn: dòng "Trả lời từ <tên gian>" (khoá theo gian của hội thoại), gõ / mở mẫu trả lời nhanh, 5 nút bên phải, Enter gửi.
// Ảnh, tệp: nút ảnh, nút tệp, dán (Ctrl/⌘+V) hoặc kéo thả vào ô; xem trước và bỏ từng cái trước khi gửi.
import { App, Button, Popover, Spin, Tooltip } from 'antd';
import { Image as ImageIcon, Lightning, LockSimple, PaperPlaneRight, Paperclip, Question, ShoppingBag, Star, Sticker } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { askStateOf, type AskStatus } from './ask-state';
import { PlatformLogo, shopCode } from '../../pages/inbox/platform';
import { filterQuickReplies, fillTemplate, insertAtToken, slashToken, type QuickReply } from '../../pages/inbox/quick-reply-utils';
import type { ConvDetailRow } from './types';
import { AttachmentStrip } from './attachment-strip';
import { FILE_ACCEPT, IMAGE_ACCEPT, MAX_FILES, type PendingFile } from './attachments';
import { fillPancakeVars } from './utils';
import { api, errMsg } from '../../api';
import { fetchQuickReplyFiles } from '../settings/quick-reply-files';
import { insertSnippet, type ComposerInsert } from './product-format';
import { SendProductsDialog } from './send-products-dialog';
import { QuickProductsStrip, sendQuickReplyProducts } from './quick-reply-products';
import { StickerPicker, type StickerKind } from './sticker-picker';

export const MAX_REPLY = 2000;

/** Mẫu trả lời nhanh sau khi điền tên khách, tên gian, tên người gửi (đúng chữ được chèn vào ô soạn) */
export const fillQuickReply = (body: string, conv: Pick<ConvDetailRow, 'customer_name' | 'page_name'>, meName: string): string =>
  fillPancakeVars(fillTemplate(body, { ten: conv.customer_name, gian: conv.page_name, toi: meName }), { customer: conv.customer_name, staff: meName, page: conv.page_name });
/** Mục ảo "/dg" trong bảng mẫu trả lời nhanh: chèn lời xin đánh giá Google (không phải mẫu lưu ở Cài đặt) */
const ASK_ID = -7001;
const ASK_REPLY: QuickReply = { id: ASK_ID, shortcut: 'dg', body: 'Xin đánh giá Google: chèn lời nhờ khách đánh giá kèm link cửa hàng của bạn' };
/** Sàn cấm gửi đường dẫn ra ngoài: không xin đánh giá ở đây. null = xin được. Hội thoại đánh giá Google thì ẩn nút. */
export function askBlockReason(platform: string): string | null {
  if (platform === 'shopee') return 'Shopee không cho gửi đường dẫn ra ngoài sàn nên không xin đánh giá Google ở đây';
  if (platform.startsWith('tiktok')) return 'TikTok không cho gửi đường dẫn ra ngoài sàn nên không xin đánh giá Google ở đây';
  return null;
}
/** TikTok chỉ nhận bình luận tối đa 150 ký tự (khớp src/inbox/send.ts) */
export const TIKTOK_COMMENT_MAX = 150;
/** Giới hạn ký tự một tin trả lời theo kênh của hội thoại */
export const replyMaxOf = (conv: { channel_kind: string; platform: string }): number =>
  conv.channel_kind === 'tiktok' && conv.platform === 'tiktok' ? TIKTOK_COMMENT_MAX : MAX_REPLY;

interface Props {
  conv: ConvDetailRow;
  meName: string;
  text: string;
  onText: (t: string) => void;
  quickReplies: QuickReply[];
  suggestOnSlash: boolean;
  sendOnPick: boolean;
  busy: boolean;
  /** Người khác đang giữ hội thoại: ô soạn khoá, chỉ trưởng nhóm bấm "Nhận lại" */
  lockedBy: string | null;
  canTakeOver: boolean;
  onTakeOver: () => void;
  sendError: string | null;
  /** `after` chạy sau khi tin chữ gửi xong (gửi thẻ sản phẩm của mẫu) */
  onSend: (text: string, after?: () => Promise<void>) => void;
  /** Ảnh, tệp đã chọn (giữ ở ChatPane để nút "Gửi" của nháp bot cũng gửi kèm) */
  files: PendingFile[];
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (key: string) => void;
  /** Enter trên ô trống hai lần liên tiếp */
  onEmptyEnterTwice: () => void;
  /** Cột phải (tab Sản phẩm) chèn link vào ô soạn qua hàm này */
  insertRef?: React.MutableRefObject<ComposerInsert | null>;
  /** Đã gửi thẻ sản phẩm từ hộp chọn sản phẩm: tải lại hội thoại để thấy tin vừa gửi */
  onProductsSent?: () => void;
}

export function Composer({ conv, meName, text, onText, quickReplies, suggestOnSlash, sendOnPick, busy, lockedBy, canTakeOver, onTakeOver, sendError, onSend, files, onAddFiles, onRemoveFile, onEmptyEnterTwice, insertRef, onProductsSent }: Props) {
  const { message, modal } = App.useApp();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(text.length);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const lastEmptyEnter = useRef(0);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  // Hộp chọn sản phẩm Sapo gửi khách: chỉ gian nối Sapo (Meta, Zalo); bấm "Chèn sản phẩm" gửi ngay thẻ sản phẩm vào chat
  const [pickProducts, setPickProducts] = useState(false);
  // Mẫu có sản phẩm vừa chèn: lần gửi kế tiếp gửi thêm thẻ sản phẩm sau tin chữ (đổi hội thoại thì bỏ)
  const [withProducts, setWithProducts] = useState<{ convId: number; reply: QuickReply } | null>(null);
  const productsOf = withProducts?.convId === conv.id ? withProducts.reply : null;
  const send = (t: string): void => {
    onSend(t, productsOf ? async () => { await sendQuickReplyProducts(conv.id, productsOf.id, message); onProductsSent?.(); } : undefined);
    setWithProducts(null);
  };
  const canPickProducts = conv.can_order === true && lockedBy === null;
  // Nhãn dán: kênh có kho nhãn dán gửi được qua API, hiện là hộp thư Messenger, Zalo OA và Shopee
  const [pickSticker, setPickSticker] = useState(false);
  const stickerKind: StickerKind | null = conv.source !== 'inbox' ? null
    : conv.channel_kind === 'meta' && conv.platform === 'facebook' ? 'messenger'
    : conv.platform === 'zalo_oa' ? 'zalo_oa'
    : conv.platform === 'shopee' ? 'shopee' : null;
  const canSticker = stickerKind !== null && lockedBy === null;
  // Kênh có giới hạn ký tự riêng (bình luận TikTok 150): cho gõ, dán thoải mái nhưng đếm ký tự và khoá nút gửi khi vượt, không tự cắt chữ
  const maxReply = replyMaxOf(conv);
  const textLen = [...text].length;
  const tooLong = textLen > maxReply;
  const canSend = (text.trim() !== '' || files.length > 0) && !tooLong;
  const code = shopCode(conv.platform, conv.page_name, conv.page_code);

  const token = suggestOnSlash ? slashToken(text, Math.min(caret, text.length)) : null;
  const open = token !== null && dismissed !== token.start;
  const askShown = conv.platform !== 'google' && askBlockReason(conv.platform) === null;
  const items = open ? filterQuickReplies(askShown ? [ASK_REPLY, ...quickReplies] : quickReplies, token.query) : [];
  const index = Math.min(active, Math.max(0, items.length - 1));
  useEffect(() => {
    if (token === null) setDismissed(null);
  }, [token === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setActive(0), [token?.query]);
  useEffect(() => {
    if (pendingCaret.current === null) return;
    const at = pendingCaret.current;
    pendingCaret.current = null;
    inputRef.current?.focus();
    inputRef.current?.setSelectionRange(at, at);
    setCaret(at);
  }, [text]);

  const fill = (body: string): string => fillQuickReply(body, conv, meName);

  const [asking, setAsking] = useState(false);
  const [askSt, setAskSt] = useState<AskStatus | null>(null);
  const askAllowed = conv.platform !== 'google' && askBlockReason(conv.platform) === null;
  useEffect(() => {
    setAskSt(null);
    if (!askAllowed) return;
    let live = true;
    api<AskStatus>(`/pk/google-review/ask-status?conversation_id=${conv.id}`).then((r) => { if (live) setAskSt(r); }).catch(() => undefined);
    return () => { live = false; };
  }, [conv.id, conv.last_message_at, askAllowed]);
  const askState = askStateOf(askSt);
  /** Đã đánh giá / đã xin / trùng tên thì hỏi lại trước khi chèn (mặc định là không xin) */
  const askWithCheck = (base?: { text: string; caret: number }): void => {
    if (askState.kind === 'none') { void askGoogle(base); return; }
    if (base) onText(base.text);
    modal.confirm({ title: askState.confirm, okText: 'Vẫn xin', cancelText: 'Không', autoFocusButton: 'cancel', onOk: () => askGoogle() });
  };
  /** Nút "Xin đánh giá Google": lấy lời xin kèm link cửa hàng của người bấm rồi chèn vào ô soạn. Không gửi; nhân viên đọc, sửa rồi bấm Gửi. */
  const askGoogle = async (base?: { text: string; caret: number }): Promise<void> => {
    if (asking) return;
    setAsking(true);
    try {
      const r = await api<{ ok: true; text: string; store: string } | { ok: false; message: string; code?: string; can_fix?: boolean }>(`/pk/google-review/ask?conversation_id=${conv.id}`);
      if (base) onText(base.text);
      if (!r.ok) {
        if (r.code === 'no_store' && r.can_fix) {
          void message.warning({
            duration: 10,
            content: <span>{r.message} <Button type="link" size="small" onClick={() => { message.destroy(); navigate('/connect?kenh=google&tab=feedback'); }}>Nối ngay</Button></span>,
          });
        } else void message.warning(r.message);
        return;
      }
      const cur = base?.text ?? inputRef.current?.value ?? text;
      const at = base?.caret ?? inputRef.current?.selectionStart ?? cur.length;
      const next = insertSnippet(cur, at, r.text);
      if (next.text.length > MAX_REPLY) {
        void message.error(`Chèn lời xin đánh giá thì tin dài quá ${MAX_REPLY} ký tự. Xoá bớt chữ đang soạn rồi thử lại.`);
        return;
      }
      pendingCaret.current = next.caret;
      onText(next.text);
      void message.info(`Đã chèn lời xin đánh giá của ${r.store}. Đọc lại rồi bấm Gửi.`);
    } catch (e) {
      void message.error(errMsg(e));
    } finally {
      setAsking(false);
    }
  };

  const pick = (r: QuickReply): void => {
    if (!token) return;
    if (r.id === ASK_ID) {
      const at = Math.min(caret, text.length);
      askWithCheck({ text: text.slice(0, token.start) + text.slice(at), caret: token.start });
      return;
    }
    const next = insertAtToken(text, token, Math.min(caret, text.length), fill(r.body));
    if (next.text.length > MAX_REPLY) {
      void message.error(`Chèn mẫu này thì tin dài quá ${MAX_REPLY} ký tự. Rút bớt nội dung rồi chèn lại.`);
      return;
    }
    // Mẫu có ảnh, tệp gắn sẵn: đưa vào danh sách gửi kèm rồi để nhân viên bấm gửi (không tự gửi, vì tệp còn đang tải về)
    const attached = r.files ?? [];
    setWithProducts(r.products?.length ? { convId: conv.id, reply: r } : null);
    if (attached.length) {
      void fetchQuickReplyFiles(attached).then(onAddFiles).catch((e: unknown) => void message.error(`Không lấy được ảnh, tệp của mẫu: ${errMsg(e)}`));
    } else if (!r.products?.length && sendOnPick && token.start === 0 && text.slice(Math.min(caret, text.length)).trim() === '') {
      onSend(next.text);
      return;
    }
    pendingCaret.current = next.caret;
    onText(next.text);
  };

  /** Nút "Mẫu trả lời nhanh": gõ hộ dấu / tại con trỏ để mở bảng gợi ý. */
  const openPicker = (): void => {
    const at = inputRef.current ? inputRef.current.selectionStart : text.length;
    const glue = at > 0 && !/\s/.test(text[at - 1]!) ? ' /' : '/';
    if (text.length + glue.length > MAX_REPLY) return;
    setDismissed(null);
    pendingCaret.current = at + glue.length;
    onText(text.slice(0, at) + glue + text.slice(at));
  };

  // Chèn đoạn (link sản phẩm) tại con trỏ của ô soạn, không gửi; đăng ký lại mỗi lần vẽ để luôn thấy chữ mới nhất
  useEffect(() => {
    if (!insertRef) return;
    insertRef.current = (snippet) => {
      if (lockedBy !== null) return 'locked';
      // Ô soạn mất focus vẫn giữ vị trí con trỏ; chữ do máy điền (nháp bot) thì con trỏ ở cuối
      const at = inputRef.current ? inputRef.current.selectionStart : text.length;
      const next = insertSnippet(text, at, snippet);
      if (next.text.length > MAX_REPLY) return 'too_long';
      pendingCaret.current = next.caret;
      onText(next.text);
      return 'ok';
    };
    return () => {
      insertRef.current = null;
    };
  });

  // Alt+S mở hộp "Chọn sản phẩm gửi cho khách"
  useEffect(() => {
    if (!canPickProducts) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyS') {
        e.preventDefault();
        setPickProducts(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canPickProducts]);

  const hasFiles = (e: React.DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files');
  const chosen = (e: React.ChangeEvent<HTMLInputElement>): void => {
    onAddFiles(Array.from(e.target.files ?? []));
    e.target.value = ''; // chọn lại đúng tệp vừa bỏ vẫn nhận
  };

  if (lockedBy !== null) {
    return (
      <div className="pk-composer locked" role="status">
        <LockSimple size={16} />
        <span><strong>{lockedBy}</strong> đang xử lý hội thoại này. {canTakeOver ? 'Bấm "Nhận lại" để trả lời thay.' : 'Nhờ trưởng nhóm giao lại nếu cần.'}</span>
        {canTakeOver && <Button size="small" type="primary" disabled={busy} onClick={onTakeOver}>Nhận lại</Button>}
      </div>
    );
  }

  return (
    <div
      className={`pk-composer${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(e) => { if (hasFiles(e)) { e.preventDefault(); setDragging(false); onAddFiles(Array.from(e.dataTransfer.files)); } }}
    >
      {dragging && <div className="pk-drop-hint" aria-hidden>Thả ảnh, tệp vào đây để gửi kèm</div>}
      {open && (
        <div className="pk-qr-pop" role="listbox" aria-label="Mẫu trả lời nhanh">
          <div className="pk-qr-head"><span>Ký tự tắt</span><span>Tin nhắn</span></div>
          {items.length === 0 && <div className="pk-qr-empty">{quickReplies.length === 0 ? 'Chưa có mẫu nào. Trưởng nhóm CS thêm mẫu ở Cài đặt, Hỗ trợ trả lời.' : 'Không có mẫu nào khớp.'}</div>}
          {items.slice(0, 30).map((r, i) => (
            <button key={r.id} type="button" role="option" aria-selected={i === index} className={i === index ? 'on' : ''} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(r); }}>
              <span className="pk-qr-key">/{r.shortcut}</span>
              <span className="pk-clip">{r.body}</span>
            </button>
          ))}
        </div>
      )}
      {sendError && <div className="pk-send-err" role="alert">{sendError}</div>}
      <AttachmentStrip items={files} onRemove={onRemoveFile} disabled={busy} />
      {productsOf && <QuickProductsStrip reply={productsOf} disabled={busy} onRemove={() => setWithProducts(null)} />}
      <div className="pk-compose-row">
      <Tooltip title={`Trả lời từ ${conv.page_name} (${code}). Luôn gửi từ gian của hội thoại này, không đổi được.`}>
        <span className="pk-compose-ava" role="img" aria-label={`Trả lời từ ${conv.page_name}`}><PlatformLogo platform={conv.platform} size={18} /></span>
      </Tooltip>
      <textarea
        ref={inputRef} className="pk-input" value={text} rows={3} maxLength={MAX_REPLY} aria-label="Nội dung trả lời"
        placeholder={`Trả lời từ ${conv.page_name}${maxReply < MAX_REPLY ? ` (kênh này nhận tối đa ${maxReply} ký tự mỗi tin)` : ''}`}
        onChange={(e) => { setCaret(e.target.selectionStart); onText(e.target.value); }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onPaste={(e) => {
          // Dán ảnh chụp màn hình hay tệp: nhận làm tệp đính kèm, không chèn chữ
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length) { e.preventDefault(); onAddFiles(pasted); }
        }}
        onKeyDown={(e) => {
          // Bộ gõ tiếng Việt đang ghép chữ: Enter lúc này là chốt chữ, không phải gửi
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (open && token) {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDismissed(token.start); return; }
            if (items.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setActive((index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length); return; }
            if (items.length > 0 && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); pick(items[index]!); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (tooLong) {
              void message.warning(`Tin đang ${textLen} ký tự, kênh này nhận tối đa ${maxReply}. Rút gọn rồi gửi.`);
              return;
            }
            if (!canSend) {
              const now = Date.now();
              if (now - lastEmptyEnter.current < 800) { lastEmptyEnter.current = 0; onEmptyEnterTwice(); } else lastEmptyEnter.current = now;
              return;
            }
            send(text);
          }
        }}
      />
      </div>
      <div className="pk-composer-foot">
        <Tooltip title={<>Phím tắt & mẹo<br />Enter để gửi, Shift + Enter để xuống dòng. Gõ / rồi chữ tắt để chèn mẫu trả lời nhanh.</>}>
          <button type="button" className="pk-tool" aria-label="Phím tắt & mẹo"><Question size={24} /></button>
        </Tooltip>
        {/* Xin đánh giá Google nằm bên trái cạnh dấu hỏi, sao vàng, tách khỏi nhóm nút gửi tệp bên phải */}
        {conv.platform !== 'google' && (() => {
          const why = askBlockReason(conv.platform);
          return why ? (
            <Tooltip title={why}><span className="pk-tool-wrap"><button type="button" className="pk-tool pk-ask" aria-label="Xin đánh giá Google" disabled><Star size={24} weight="fill" /></button></span></Tooltip>
          ) : (
            <>
            <Tooltip title={askState.kind === 'none' ? `Xin đánh giá Google (hoặc gõ /dg): chèn lời nhờ khách đánh giá kèm link cửa hàng của bạn, bạn đọc rồi bấm Gửi${askState.hint ? `. ${askState.hint}` : ''}` : `${askState.label}. Bấm để xin lại (sẽ hỏi trước). ${askState.kind === 'maybe' ? 'Khớp theo tên nên chưa chắc.' : ''}`}>
              <button type="button" className={askState.kind === 'none' ? 'pk-tool pk-ask' : `pk-tool pk-ask-chip ${askState.kind}`} aria-label={askState.kind === 'none' ? 'Xin đánh giá Google' : askState.label} aria-busy={asking} disabled={asking} onClick={() => askWithCheck()}>
                <Star size={askState.kind === 'none' ? 24 : 16} weight="fill" />
                {askState.kind !== 'none' && <span className="pk-clip">{askState.label}</span>}
              </button>
            </Tooltip>
            </>
          );
        })()}
        {(maxReply < MAX_REPLY || text.length > MAX_REPLY - 200) && <span className={`pk-count${tooLong ? ' over' : ''}`} role={tooLong ? 'alert' : undefined}>{textLen}/{maxReply}</span>}
        <span className="pk-tools">
          {canSticker ? (
            <Popover
              trigger="click" placement="topRight" open={pickSticker} onOpenChange={setPickSticker} destroyOnHidden
              content={<StickerPicker convId={conv.id} kind={stickerKind ?? 'messenger'} onSent={() => { setPickSticker(false); onProductsSent?.(); inputRef.current?.focus(); }} />}
            >
              <Tooltip title={pickSticker ? '' : 'Nhãn dán'}><button type="button" className="pk-tool" aria-label="Nhãn dán" aria-expanded={pickSticker}><Sticker size={24} /></button></Tooltip>
            </Popover>
          ) : (
            <Tooltip title="Nhãn dán: kênh này chưa gửi được qua botHub"><span className="pk-tool-wrap"><button type="button" className="pk-tool" aria-label="Nhãn dán" disabled><Sticker size={24} /></button></span></Tooltip>
          )}
          <Tooltip title={files.length >= MAX_FILES ? `Tối đa ${MAX_FILES} tệp mỗi lần` : 'Video và Tài liệu'}><span className="pk-tool-wrap"><button type="button" className="pk-tool" aria-label="Video và Tài liệu" disabled={files.length >= MAX_FILES} onClick={() => fileInput.current?.click()}><Paperclip size={24} /></button></span></Tooltip>
          <Tooltip title={files.length >= MAX_FILES ? `Tối đa ${MAX_FILES} tệp mỗi lần` : 'Bộ sưu tập'}><span className="pk-tool-wrap"><button type="button" className="pk-tool" aria-label="Bộ sưu tập (gửi ảnh)" disabled={files.length >= MAX_FILES} onClick={() => imageInput.current?.click()}><ImageIcon size={24} /></button></span></Tooltip>
          <Tooltip title="Trả lời nhanh"><button type="button" className="pk-tool" aria-label="Trả lời nhanh" onClick={openPicker}><Lightning size={24} /></button></Tooltip>
          {conv.can_order === true && <Tooltip title="Gửi sản phẩm (Alt + S)"><button type="button" className="pk-tool" aria-label="Gửi sản phẩm" onClick={() => setPickProducts(true)}><ShoppingBag size={24} /></button></Tooltip>}
          <Tooltip title={<>Enter để gửi<br />Shift + Enter để xuống dòng</>}>
            <span className="pk-tool-wrap">
              <button type="button" className={`pk-tool send${canSend ? ' ready' : ''}`} aria-label="Gửi" aria-busy={busy} disabled={!canSend || busy} onClick={() => send(text)}>
                {busy ? <Spin size="small" /> : <PaperPlaneRight size={24} weight="fill" />}
              </button>
            </span>
          </Tooltip>
        </span>
      </div>
      {conv.can_order === true && <SendProductsDialog convId={conv.id} open={pickProducts} onClose={() => { setPickProducts(false); inputRef.current?.focus(); }} onSent={() => { setPickProducts(false); onProductsSent?.(); inputRef.current?.focus(); }} />}
      <input ref={imageInput} type="file" hidden multiple accept={IMAGE_ACCEPT} onChange={chosen} aria-hidden tabIndex={-1} />
      <input ref={fileInput} type="file" hidden multiple accept={FILE_ACCEPT} onChange={chosen} aria-hidden tabIndex={-1} />
    </div>
  );
}
