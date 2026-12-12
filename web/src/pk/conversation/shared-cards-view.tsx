// Thẻ Messenger/Instagram trong tin (thẻ sản phẩm khách chọn từ danh mục của Trang, thẻ generic do app khác gửi), vẽ từ messages.meta.shared_cards:
// ảnh, tên, giá hoặc dòng phụ, nút "Xem sản phẩm" khi có đường dẫn. Ảnh lấy thẳng từ địa chỉ của nền tảng/cửa hàng (không qua máy chủ botHub); chỉ nhận https.
import { Thumb } from './order-thumb';

export interface SharedCardData {
  kind: 'product' | 'generic';
  title: string;
  subtitle?: string | null;
  price?: string | null;
  image_url?: string | null;
  url?: string | null;
}

const safeUrl = (u: string | null | undefined): string | null => (u && /^https:\/\//.test(u) ? u : null);

export function SharedCardsView({ cards }: { cards: SharedCardData[] }) {
  return (
    <div className="pk-pcards" role="group" aria-label="Thẻ trong tin">
      {cards.map((c, i) => {
        const url = safeUrl(c.url);
        const line = c.price ?? c.subtitle;
        return (
          <div key={i} className="pk-plink pk-scard">
            <Thumb src={safeUrl(c.image_url)} />
            <span className="pk-ocard-main">
              <span className="pk-clip" title={c.title}>{c.title}</span>
              {line && <span className="pk-dim">{c.price ? `Giá: ${c.price}` : c.subtitle}</span>}
              {url && <a className="pk-scard-btn" href={url} target="_blank" rel="noopener noreferrer">Xem sản phẩm</a>}
            </span>
          </div>
        );
      })}
    </div>
  );
}
