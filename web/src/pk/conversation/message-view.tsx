// Một bong bóng tin: SĐT và email trong tin được tô nổi kèm nút chép, ảnh đi qua máy chủ bot, trạng thái gửi.
import { UserAvatar } from '../user-avatar';
import { CustomerAvatar } from './customer-avatar';
import { App, Tooltip } from 'antd';
import { ArrowClockwise, Check, Copy, DownloadSimple, FileText, IdentificationCard, Translate, WarningCircle } from '@phosphor-icons/react';
import { Fragment, useState } from 'react';
import { findContacts } from './contact-detect';
import { fmtSize } from './attachments';
import { cardTarget } from './card-format';
import { OrderCardView } from './order-card-view';
import { PlatformCard } from './platform-card';
import { ProductCardsView } from './product-cards-view';
import { SharedCardsView } from './shared-cards-view';
import { ProductLinkCards } from './product-link-cards';
import { LinkPreviewCard } from './link-preview';
import type { PkMsg } from './types';
import { copyText, fmtHm, prettyPhone } from './utils';
import { sendErrorText } from './send-error-text';

const mediaUrl = (messageId: number, index: number): string => `/api/inbox/media/${messageId}/${index}`;

const ATTACHMENT_LABELS: Record<string, string> = {
  sticker: '[Nhãn dán]', video: '[Video]', audio: '[Tin nhắn thoại]', voice: '[Tin nhắn thoại]', file: '[Tệp]', location: '[Vị trí]',
  template: '[Mẫu tin có nút bấm]', reel: '[Reel được chia sẻ]', post: '[Bài viết được chia sẻ]', share: '[Nội dung được chia sẻ]',
  fallback: '[Liên kết được chia sẻ]', link: '[Liên kết]', gif: '[Ảnh động]', image: '[Ảnh không tải được]', photo: '[Ảnh không tải được]',
};

/** Chữ hiện cho tệp đính kèm botHub chưa vẽ được: tiếng Việt theo loại, loại lạ thì ghi chung. */
export function attachmentLabel(type: string): string {
  return ATTACHMENT_LABELS[type.toLowerCase()] ?? '[Tệp đính kèm]';
}

/** Tệp botHub giữ hộ: WhatsApp (gửi đến, gửi đi) 7 ngày; tệp gửi đi ở các kênh khác 30 ngày khi chưa đổi được sang link của nền tảng */
export const FILE_KEEP_DAYS = 7;
export const FILE_KEEP_DAYS_OTHER = 30;
export const imageExpiredLabel = (days: number = FILE_KEEP_DAYS): string => `Ảnh đã hết hạn lưu (${days} ngày)`;
export const IMAGE_EXPIRED_LABEL = imageExpiredLabel();
export const fileExpiredLabel = (name?: string, days: number = FILE_KEEP_DAYS): string => `Tệp đã hết hạn lưu (${days} ngày)${name ? `: ${name}` : ''}`;
/** Tệp khách gửi qua WhatsApp quét mã (mã tệp có chữ; mã của WhatsApp Cloud API chỉ gồm số và do Meta giữ) đã quá hạn lưu theo giờ của tin */
export const isStoredMediaExpired = (mediaId: string | undefined, at: string, nowMs = Date.now()): boolean =>
  !!mediaId && !/^\d+$/.test(mediaId) && nowMs - new Date(at).getTime() > FILE_KEEP_DAYS * 86_400_000;
/** Dòng chữ thay thế mà cầu nối tự ghi cho tệp khách gửi; đã có ô tệp bấm tải thì không hiện lại */
const mediaPlaceholder = (f: { type: string; name?: string }): string => (f.type === 'video' ? '[Video]' : f.type === 'audio' ? '[Tin nhắn thoại]' : `[Tệp${f.name && f.name !== 'Tệp' ? `: ${f.name}` : ''}]`);

/** Máy chủ ảnh của các nền tảng mà trình duyệt lấy thẳng được (khớp img-src ở src/server/csp.ts). WhatsApp cần token nên không có ở đây. */
export const DIRECT_IMAGE_HOSTS = ['zdn.vn', 'zadn.vn', 'fbcdn.net', 'cdninstagram.com', 'susercontent.com', 'shopeemobile.com', 'sp.mms.shopee.sg', 'tiktokcdn.com', 'tiktokcdn-us.com', 'ibyteimg.com', 'byteimg.com'];

/** Ảnh khách gửi nằm ở máy chủ ảnh của nền tảng: trả địa chỉ đó để trình duyệt lấy thẳng (nhanh hơn vòng qua máy chủ botHub); không thì null. */
export function directImageUrl(raw: string | undefined): string | null {
  return directUrl(raw, DIRECT_IMAGE_HOSTS);
}

/**
 * Máy chủ video của các nền tảng mà trình duyệt phát thẳng được (khớp media-src ở src/server/csp.ts).
 * Đã thấy trong tin thật: Facebook video.xx.fbcdn.net, Shopee *.vod.susercontent.com, Zalo video-stal-*.dlmd.me.
 */
export const DIRECT_VIDEO_HOSTS = ['fbcdn.net', 'cdninstagram.com', 'susercontent.com', 'dlmd.me', 'zdn.vn', 'zadn.vn', 'tiktokcdn.com', 'tiktokcdn-us.com'];

/** Video khách gửi nằm ở máy chủ của nền tảng: trả địa chỉ đó để phát thẳng trong khung chat; không thì null. */
export function directVideoUrl(raw: string | undefined): string | null {
  return directUrl(raw, DIRECT_VIDEO_HOSTS);
}

function directUrl(raw: string | undefined, hosts: string[]): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && hosts.some((h) => host.endsWith(`.${h}`)) ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Ảnh trong hội thoại. Có địa chỉ lấy thẳng từ nền tảng thì dùng trước cho nhanh; lỗi (link hết hạn, bị chặn) thì chuyển sang tải qua máy chủ botHub.
 * Cả hai đường đều hỏng (nền tảng đã xoá ảnh, link không xin lại được) thì báo rõ thay cho biểu tượng ảnh vỡ.
 */
export const IMAGE_GONE_LABEL = '[Ảnh không còn trên nền tảng]';
function ChatImage({ direct, proxied, small }: { direct: string | null; proxied: string; small?: boolean }) {
  const [src, setSrc] = useState(direct ?? proxied);
  const [gone, setGone] = useState(false);
  if (gone) return <div className="pk-dim">{IMAGE_GONE_LABEL}</div>;
  return (
    <a href={src} target="_blank" rel="noreferrer noopener">
      <img className={small ? 'pk-img pk-img-sticker' : 'pk-img'} src={src} alt={small ? 'Nhãn dán' : 'Ảnh trong hội thoại'} loading="lazy" referrerPolicy="no-referrer" onError={() => { if (src !== proxied) setSrc(proxied); else setGone(true); }} />
    </a>
  );
}

/**
 * Video trong hội thoại: trình duyệt của nhân viên phát thẳng từ máy chủ của nền tảng, không tải về máy chủ botHub.
 * Máy chủ lạ thì chỉ đưa link mở ở thẻ mới; link hết hạn (nền tảng chỉ giữ một thời gian) thì báo rõ thay vì khung đen.
 */
function ChatVideo({ url }: { url: string }) {
  const direct = directVideoUrl(url);
  const [failed, setFailed] = useState(false);
  if (direct && !failed) return <video className="pk-video" controls preload="metadata" playsInline src={direct} onError={() => setFailed(true)} />;
  return (
    <div className="pk-video-off">
      <span className="pk-dim">{failed ? 'Không phát được video ở đây, link của nền tảng có thể đã hết hạn.' : '[Video]'}</span>
      <a href={url} target="_blank" rel="noreferrer noopener">Mở ở thẻ mới</a>
    </div>
  );
}

/** Ảnh đại diện trên danh thiếp Zalo (tải qua máy chủ); danh thiếp không có ảnh hoặc ảnh hết hạn thì hiện biểu tượng danh thiếp. */
function CardAvatar({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <IdentificationCard size={28} aria-hidden />
    : <img className="pk-contact-ava" src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
}
const fileUrl = (fileId: string): string => `/api/inbox/files/${fileId}`;
/** Tệp đã chuyển sang tệp của nền tảng: máy chủ xin địa chỉ mới (link của nền tảng có hạn) rồi chuyển hướng, không giữ nội dung tệp */
const platformFileUrl = (messageId: number, index: number): string => `/api/inbox/file/${messageId}/${index}`;

/** Chữ của tin chia thành đoạn thường và đoạn SĐT, email (tô nổi, có nút chép). */
const URL_RE = /https?:\/\/[^\s<>"']+/g;

/** Chữ của tin: số điện thoại, email có nút chép; đường link bọc riêng để thu gọn được khi có thẻ sản phẩm bên dưới (số trong link không bị coi là số điện thoại). */
export function RichText({ text }: { text: string }) {
  const { message } = App.useApp();
  const contacts = (chunk: string, base: string): React.ReactNode[] => {
    const found = findContacts(chunk);
    if (!found.length) return [<Fragment key={base}>{chunk}</Fragment>];
    const parts: React.ReactNode[] = [];
    let at = 0;
    found.forEach((f, i) => {
      if (f.start < at) return;
      if (f.start > at) parts.push(<Fragment key={`${base}t${i}`}>{chunk.slice(at, f.start)}</Fragment>);
      const shown = chunk.slice(f.start, f.end);
      parts.push(
        <span key={`${base}f${i}`} className={`pk-hl pk-hl-${f.kind}`}>
          {shown}
          <button
            type="button" className="pk-copy" title={f.kind === 'phone' ? 'Chép số điện thoại' : 'Chép email'} aria-label={f.kind === 'phone' ? `Chép số ${prettyPhone(f.value)}` : `Chép ${f.value}`}
            onClick={() => void copyText(f.value).then((ok) => (ok ? message.success(f.kind === 'phone' ? 'Đã chép số điện thoại' : 'Đã chép email') : message.error('Trình duyệt không cho chép, hãy chọn và chép tay')))}
          >
            <Copy size={12} />
          </button>
        </span>,
      );
      at = f.end;
    });
    if (at < chunk.length) parts.push(<Fragment key={`${base}tail`}>{chunk.slice(at)}</Fragment>);
    return parts;
  };
  const out: React.ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    if (start > last) out.push(...contacts(text.slice(last, start), `c${n}`));
    out.push(<a key={`u${n}`} className="pk-msg-url" href={m[0]} target="_blank" rel="noreferrer noopener" title={m[0]}>{m[0]}</a>);
    last = start + m[0].length;
    n++;
  }
  if (last < text.length) out.push(...contacts(text.slice(last), `c${n}`));
  return <>{out}</>;
}

/** Khối trích ở đầu bong bóng: tin cũ mà người gửi bấm "Trả lời" vào, để biết "cái này" là cái nào. */
function QuoteBlock({ m, onJump }: { m: PkMsg; onJump?: (messageId: number) => void }) {
  const q = m.quote;
  if (!q) return <div className="pk-quote"><span className="pk-quote-text pk-dim">Trả lời một tin cũ chưa có trong botHub</span></div>;
  const who = q.sender === 'customer' ? 'Tin của khách' : 'Tin của shop';
  const body = q.text?.trim() || (q.files.includes('image') ? '[Ảnh]' : q.files.length ? '[Tệp đính kèm]' : kindLabel({ kind: q.kind, sender: q.sender }));
  const inner = (
    <>
      <span className="pk-quote-who">{who}</span>
      <span className="pk-quote-text">{body}</span>
    </>
  );
  // Bấm khối trích để nhảy lên tin gốc trong khung chat
  return onJump
    ? <button type="button" className="pk-quote pk-quote-btn" title="Bấm để xem tin gốc" onClick={() => onJump(q.id)}>{inner}</button>
    : <div className="pk-quote">{inner}</div>;
}

const SEND_TEXT: Record<string, string> = { failed: 'Gửi lỗi', unknown: 'Không rõ khách đã nhận chưa', sending: 'Đang gửi' };
/** Tin do việc tự động gửi: ghi rõ trên bong bóng (nhắn riêng đi vào Messenger/Instagram của khách, không nằm dưới bình luận). */
export const AUTO_KIND: Record<string, string> = {
  private_reply: 'Nhắn riêng theo luật bình luận',
  comment_reply: 'Trả lời công khai theo luật bình luận',
  broadcast: 'Gửi hàng loạt',
};

/** Tin do Meta tự gửi thay Page (lời chào và câu trả lời soạn sẵn của quảng cáo, câu hỏi thường gặp, tin trả lời tự động): khách đã nhận, chưa ai trả lời */
export const AUTO_META_LABEL = 'Tin tự động của Meta';

/** Nhãn trên bong bóng tin tự động; nhắn riêng do nhân viên bấm ở bình luận thì không ghi "theo luật". */
export const autoKindLabel = (m: Pick<PkMsg, 'kind' | 'sender'>): string | null =>
  m.kind === 'private_reply' && m.sender === 'staff' ? 'Nhắn riêng vào Messenger/Instagram của khách' : (m.kind && AUTO_KIND[m.kind]) || null;

/**
 * Bong bóng kiểu Pancake: khách trắng bên trái (ảnh khách 32 ở tin đầu chuỗi), trang xanh lá nhạt bên phải.
 * Giờ và người gửi (Bot, tên nhân viên) hiện khi rê chuột; trạng thái gửi là biểu tượng 14 cạnh bong bóng; lỗi gửi hiện chữ đỏ dưới bong bóng.
 */
export function Bubble({ m, ava, convId, hideCard, footer, onQuoteJump }: {
  m: PkMsg; ava?: { name: string | null; src: string | null } | null; convId?: number; hideCard?: boolean;
  /** Bấm khối trích: khung chat cuộn tới tin gốc */
  onQuoteJump?: (messageId: number) => void;
  /** Hàng nút dưới bong bóng (bình luận khách: Thích, Nhắn riêng) */
  footer?: React.ReactNode;
}) {
  const mine = m.sender !== 'customer';
  // Tin nhân viên không có người gửi trong botHub: trả thẳng trên app sàn/Facebook (sàn không cho biết tài khoản nào), cần nhìn ra (03/12)
  const who = m.sender === 'bot' ? 'Bot' : m.sender === 'staff' ? (m.auto ? AUTO_META_LABEL : m.staff_name ?? (m.staff_user_id ? 'Nhân viên' : 'Trả ngoài botHub')) : null;
  const files = m.attachments ?? [];
  const card = convId !== undefined && !hideCard ? cardTarget(m) : null;
  const hasCard = !!m.order_card || (m.product_cards?.length ?? 0) > 0;
  // Thẻ do nền tảng gửi (thẻ sản phẩm từ danh mục, thẻ generic): thay nhãn chung "[Mẫu tin có nút bấm]"; chữ khách gõ kèm theo vẫn hiện
  const hasShared = (m.shared_cards?.length ?? 0) > 0;
  const bad = m.send_status === 'failed' || m.send_status === 'unknown';
  const tip = m.sender === 'staff' && m.staff_user_id ? (
    <span className="pk-tip-who"><UserAvatar userId={m.staff_user_id} name={who ?? ''} size={18} /> {who} · {fmtHm(m.at)}</span>
  ) : `${who ? `${who} · ` : ''}${fmtHm(m.at)}`;
  return (
    <div className={`pk-msg ${mine ? 'out' : 'in'}`}>
      {!mine && <span className="pk-msg-ava">{ava && <CustomerAvatar name={ava.name} src={ava.src} size="msg" />}</span>}
      <div className="pk-msg-body">
      <Tooltip title={tip} placement={mine ? 'left' : 'right'} mouseEnterDelay={0.3}>
      <div className={`pk-bubble${bad ? ' bad' : ''}`}>
        {card && convId !== undefined && <PlatformCard convId={convId} target={card} fallback={!m.text && !files.length ? <div className="pk-msg-text pk-dim">{kindLabel(m)}</div> : undefined} />}
        {autoKindLabel(m) && <div className="pk-msg-auto">{autoKindLabel(m)}</div>}
        {m.auto && <div className="pk-msg-auto">{AUTO_META_LABEL}</div>}
        {(m.has_quote || m.quote) && <QuoteBlock m={m} onJump={onQuoteJump} />}
        {m.order_card && <OrderCardView card={m.order_card} />}
        {m.product_cards && m.product_cards.length > 0 && <ProductCardsView cards={m.product_cards} />}
        {m.shared_cards && m.shared_cards.length > 0 && <SharedCardsView cards={m.shared_cards} />}
        {/* Tin có thẻ đơn hàng hoặc thẻ sản phẩm: chỉ vẽ thẻ. Kênh nhận tin chữ vẫn gửi chữ cho khách, đây chỉ là cách hiện ở khung chat nhân viên */}
        {m.text && !hasCard && !files.some((f) => f.mediaId && ['file', 'video', 'audio'].includes(f.type) && m.text === mediaPlaceholder(f)) && <div className="pk-msg-text"><RichText text={m.text} /></div>}
        {m.vi_translation && !hasCard && m.vi_translation.replace(/\s+/g, ' ').trim().toLowerCase() !== (m.text ?? '').replace(/\s+/g, ' ').trim().toLowerCase() && <div className="pk-msg-trans" title="Bản dịch tiếng Việt"><RichText text={m.vi_translation} /></div>}
        {m.original_vi && !hasCard && <div className="pk-msg-trans pk-msg-trans-typed" title="Câu tiếng Việt đã gõ, đã dịch sang ngôn ngữ của khách khi gửi"><Translate className="pk-msg-trans-icon" size={13} aria-label="Câu đã gõ trước khi dịch" /><span><RichText text={m.original_vi} /></span></div>}
        {convId !== undefined && m.text && !hasCard && m.id > 0 && <ProductLinkCards convId={convId} text={m.text} />}
        {convId !== undefined && m.text && !hasCard && m.id > 0 && <LinkPreviewCard convId={convId} text={m.text} />}
        {!card && !m.text && !hasCard && !hasShared && !files.length && <div className="pk-msg-text pk-dim">{kindLabel(m)}</div>}
        {files.map((f, i) =>
          f.type === 'template' && hasShared ? null : f.expired ? (
            <div key={i} className="pk-dim">{f.type === 'image' ? imageExpiredLabel(f.keep_days) : fileExpiredLabel(f.name, f.keep_days)}</div>
          ) : f.mediaId && isStoredMediaExpired(f.mediaId, m.at) && (f.type === 'image' || f.type === 'photo') ? (
            <div key={i} className="pk-dim">{IMAGE_EXPIRED_LABEL}</div>
          ) : f.mediaId && ['file', 'video', 'audio'].includes(f.type) ? (
            isStoredMediaExpired(f.mediaId, m.at) ? (
              <div key={i} className="pk-dim">{fileExpiredLabel(f.name)}</div>
            ) : (
              <a key={i} className="pk-filechip" href={platformFileUrl(m.id, i)} download={f.name} rel="noreferrer noopener">
                <FileText size={24} aria-hidden />
                <span className="pk-filechip-info"><span className="pk-clip">{f.name ?? 'Tệp'}</span><span className="pk-dim">{f.size ? fmtSize(f.size) : ''}</span></span>
                <DownloadSimple size={16} aria-label="Tải xuống" />
              </a>
            )
          ) : f.file_id && f.type === 'image' ? (
            <a key={i} href={fileUrl(f.file_id)} target="_blank" rel="noreferrer noopener">
              <img className="pk-img" src={fileUrl(f.file_id)} alt={f.name ?? 'Ảnh đã gửi'} loading="lazy" />
            </a>
          ) : f.file_id ? (
            <a key={i} className="pk-filechip" href={fileUrl(f.file_id)} download={f.name} rel="noreferrer noopener">
              <FileText size={24} aria-hidden />
              <span className="pk-filechip-info"><span className="pk-clip">{f.name ?? 'Tệp'}</span><span className="pk-dim">{f.size ? fmtSize(f.size) : ''}</span></span>
              <DownloadSimple size={16} aria-label="Tải xuống" />
            </a>
          ) : m.id < 0 ? (
            // Bản tạm lúc đang gửi: ảnh xem trước tại máy, tệp hiện tên
            f.url && f.type === 'image' ? <img key={i} className="pk-img" src={f.url} alt={f.name ?? 'Ảnh đang gửi'} /> : <div key={i} className="pk-filechip"><FileText size={24} aria-hidden /><span className="pk-clip">{f.name ?? 'Tệp'}</span></div>
          ) : f.type === 'file' && f.url && f.mid ? (
            <a key={i} className="pk-filechip" href={platformFileUrl(m.id, i)} target="_blank" rel="noreferrer noopener">
              <FileText size={24} aria-hidden />
              <span className="pk-filechip-info"><span className="pk-clip">{f.name ?? 'Tệp'}</span><span className="pk-dim">{f.size ? fmtSize(f.size) : ''}</span></span>
              <DownloadSimple size={16} aria-label="Mở tệp" />
            </a>
          ) : (f.url || f.mediaId) && (f.type === 'image' || f.type === 'photo') ? (
            <ChatImage key={i} direct={directImageUrl(f.url)} proxied={mediaUrl(m.id, i)} />
          ) : f.type === 'sticker' && f.url ? (
            // Nhãn dán là một ảnh nhỏ: hiện đúng hình khách gửi
            <ChatImage key={i} direct={directImageUrl(f.url)} proxied={mediaUrl(m.id, i)} small />
          ) : f.type === 'video' && f.url && /^https:\/\//i.test(f.url) ? (
            <ChatVideo key={i} url={f.url} />
          ) : m.kind === 'business_card' ? (
            // Danh thiếp Zalo: tên nằm ở phần chữ của tin; số điện thoại có khi Zalo gửi kèm
            <div key={i} className="pk-filechip pk-contact-card">
              <CardAvatar src={mediaUrl(m.id, i)} />
              <span className="pk-filechip-info">
                <span className="pk-contact-label">Danh thiếp Zalo</span>
                {cardPhone(m.card_phone) ? <a href={`tel:${cardPhone(m.card_phone)}`}>{prettyPhone(cardPhone(m.card_phone)!)}</a> : <span className="pk-contact-none">Không kèm số điện thoại</span>}
              </span>
            </div>
          ) : f.type === 'link' && f.url && (m.text ?? '').includes(f.url) ? (
            // Link đã nằm trong phần chữ của tin (kèm thẻ sản phẩm nếu là sản phẩm của shop): không hiện thêm dòng nào
            null
          ) : f.type === 'link' && f.url && !/^https:\/\/(www\.)?zaloapp\.com\/?$/.test(f.url) ? (
            // Link khách gửi mà phần chữ của tin chưa có: hiện địa chỉ bấm được. Chữ đã có link đó thì không lặp lại (thẻ sản phẩm bên dưới bấm là mở)
            <div key={i} className="pk-link-att">
              <a href={f.url} target="_blank" rel="noreferrer noopener">{f.url}</a>
              {m.link_description && <div className="pk-dim">{m.link_description}</div>}
            </div>
          ) : (f.type === 'fallback' || f.type === 'link') && (m.text ?? '').trim() ? (
            // Phần xem trước liên kết mà nền tảng gắn kèm (Facebook gọi là fallback): tin đã có chữ và link nên không hiện thêm dòng nào
            null
          ) : (
            <div key={i} className="pk-dim">{attachmentLabel(f.type)}</div>
          ),
        )}
        {/* Giờ nhắn luôn hiện ở góc tin (yêu cầu 03/12); rê chuột vẫn thấy người gửi */}
        <span className="pk-msg-time">{fmtHm(m.at)}</span>
      </div>
      </Tooltip>
      {bad && (
        <span className="pk-msg-err" role="alert"><WarningCircle size={14} weight="fill" /> {SEND_TEXT[m.send_status!]}{m.send_error ? `: ${sendErrorText(m.send_error)}` : ''}</span>
      )}
      {footer}
      </div>
      {mine && (
        <span className="pk-msg-state">
          {m.send_status === 'sending' && <ArrowClockwise size={14} aria-label="Đang gửi" />}
          {m.send_status === 'sent' && <Check size={14} weight="bold" aria-label="Đã gửi" />}
          {bad && <WarningCircle size={14} weight="fill" color="#cf1322" aria-label={SEND_TEXT[m.send_status!]} />}
        </span>
      )}
    </div>
  );
}

/** Tin không có chữ, không có ảnh: nói rõ khách gửi gì (thẻ sản phẩm, nhãn dán, đơn hàng…) thay vì bong bóng trống. */
export function kindLabel(m: Pick<PkMsg, 'kind' | 'product_id' | 'order_id'> & { sender?: PkMsg['sender'] }): string {
  switch (m.kind) {
    case 'item': case 'product': case 'variation_card': case 'PRODUCT_CARD':
      return `[${m.sender && m.sender !== 'customer' ? 'Đã gửi' : 'Khách gửi'} thẻ sản phẩm${m.product_id ? ` · mã ${m.product_id}` : ''}]`;
    case 'order': return `[Khách gửi đơn hàng${m.order_id ? ` · mã ${m.order_id}` : ''}]`;
    case 'sticker': return '[Nhãn dán]';
    case 'video': return '[Video]';
    case 'image': return '[Ảnh không tải được]';
    case 'voucher': return '[Khách gửi mã giảm giá]';
    default: return m.kind ? `[Tin dạng ${m.kind}]` : '[Tin không có chữ]';
  }
}

/** Số trên danh thiếp Zalo (84xxxxxxxxx hoặc 0xxxxxxxxx) về dạng 0xxxxxxxxx; số khác giữ nguyên chữ số; sai dạng thì null. */
export function cardPhone(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  if (!/^\+?\d{8,15}$/.test(t)) return null;
  const d = t.replace(/^\+/, '');
  return /^84\d{9}$/.test(d) ? `0${d.slice(2)}` : d;
}
