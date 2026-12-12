// Thẻ sản phẩm nhân viên đã gửi thẳng vào chat, vẽ trong khung chat từ dữ liệu lưu cùng tin (messages.meta.product_cards): ảnh, tên, "Giá: …",
// bấm mở trang sản phẩm ở tab mới. Mọi chuỗi vẽ bằng React; địa chỉ chỉ nhận https.
import { vnd } from './money';
import { Thumb } from './order-thumb';

export interface ProductCardData { title: string; variant: string | null; price_vnd: number; image_url: string | null; url: string | null }

const safeUrl = (u: string | null): string | null => (u && /^https:\/\//.test(u) ? u : null);

export function ProductCardsView({ cards }: { cards: ProductCardData[] }) {
  return (
    <div className="pk-pcards" role="group" aria-label="Thẻ sản phẩm đã gửi">
      {cards.map((c, i) => {
        const url = safeUrl(c.url);
        const body = (
          <>
            <Thumb src={c.image_url} />
            <span className="pk-ocard-main">
              <span className="pk-clip" title={c.title}>{c.title}{c.variant ? ` - ${c.variant}` : ''}</span>
              <span className="pk-dim">Giá: {vnd(c.price_vnd)}</span>
            </span>
          </>
        );
        return url
          ? <a key={i} className="pk-plink" href={url} target="_blank" rel="noopener noreferrer" title="Mở trang sản phẩm">{body}</a>
          : <div key={i} className="pk-plink">{body}</div>;
      })}
    </div>
  );
}
