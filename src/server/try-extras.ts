// Thử bot: tin của "khách" có thể là thẻ sản phẩm của sàn hoặc kèm một ảnh, để thử trước khi bật cho khách thật.
// Đi đúng đường của bot thật: thẻ tra tên qua app sàn (bridge-card) rồi đổi thành một dòng chữ (platform-cards); ảnh đưa cho AI xem.
import type { AiImage } from '../lib/ai-providers/types.js';
import { describeCard, type CardLookup } from '../inbox/platform-cards.js';
import { cardProductFound, sharedCardAsk, type CardProductFinder } from '../inbox/shared-card-ask.js';
import { sharedCardsLine, type SharedCard } from '../inbox/shared-cards.js';
import { cardLookupFor } from './card-lookup.js';
import { HttpError } from './util.js';
import type { CardDeps } from './bridge-card.js';

export const TRY_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
/** Ảnh gửi lên là chuỗi base64; cả thân yêu cầu API tối đa 1 MB nên ảnh phải thu nhỏ trước (trình duyệt làm) */
export const TRY_IMAGE_MAX_B64 = 800_000;

export interface TryExtraInput {
  card?: { product_id: string };
  /** Khách Messenger/Instagram gửi thẻ sản phẩm của danh mục Trang (tên, giá, mã của gian), không kèm chữ */
  sharedCard?: { title: string; price?: string; retailer_id?: string };
  image?: { media_type: (typeof TRY_IMAGE_TYPES)[number]; data: string };
}

export interface TryExtras {
  /** Dòng mô tả thẻ (để hiện và làm ngữ cảnh ở câu sau) */
  cardLine?: string;
  /** Thẻ đã đọc được tên: bot trả lời như tin có nội dung; chưa đọc được thì để trống (bot chuyển nhân viên như thật) */
  cardText?: string;
  /** Thẻ sản phẩm Messenger/Instagram vừa thử; bot chỉ trả lời sau khi tra ra sản phẩm (xem resolveSharedCardAsk) */
  sharedCard?: SharedCard;
  images: AiImage[];
}

export interface TryExtraDeps extends CardDeps {
  /** Test thay hàm tra thẻ */
  cardLookup?: CardLookup | null;
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Dựng phần thẻ và ảnh của một lượt thử; sai đầu vào thì HttpError 400. */
export async function resolveTryExtras(page: { channel_kind: string; platform: string; external_id: string | null } | null, input: TryExtraInput, deps: TryExtraDeps = {}): Promise<TryExtras> {
  const out: TryExtras = { images: [] };
  if (input.image) {
    if (input.image.data.length > TRY_IMAGE_MAX_B64 || !B64_RE.test(input.image.data)) throw new HttpError(400, 'Ảnh không hợp lệ hoặc quá lớn');
    out.images.push({ mediaType: input.image.media_type, base64: input.image.data });
  }
  if (input.sharedCard) {
    // Thẻ danh mục của Trang chỉ có ở Messenger, Instagram (gian sàn dùng thẻ sàn ở trên)
    if (page && page.platform !== 'facebook' && page.platform !== 'instagram') throw new HttpError(400, 'Thẻ sản phẩm danh mục chỉ thử được ở gian Facebook hoặc Instagram: hãy chọn gian đó hoặc bỏ chọn gian');
    const { title, price, retailer_id } = input.sharedCard;
    out.sharedCard = { kind: 'product', title, ...(price ? { price } : {}), ...(retailer_id ? { retailer_id } : {}) };
    out.cardLine = sharedCardsLine([out.sharedCard], true).replace(/^\[|\]$/g, '');
  }
  if (input.card) {
    // Gian phải là gian sàn có thẻ (kể cả khi test thay hàm tra)
    const real = page ? cardLookupFor(page.channel_kind, page.platform, page.external_id, deps) : null;
    const lookup = real ? (deps.cardLookup ?? real) : null;
    if (!lookup) throw new HttpError(400, 'Thẻ sản phẩm chỉ thử được ở gian Shopee hoặc TikTok Shop: hãy chọn gian');
    const line = await describeCard({ kind: 'item', product_id: input.card.product_id }, lookup);
    if (line) {
      out.cardLine = line.text;
      if (line.resolved) out.cardText = line.text;
    }
  }
  return out;
}

/**
 * Thử như khi công tắc "Bot trả lời khi khách chỉ gửi thẻ sản phẩm" đang bật (để thử trước khi bật thật): giống hộp thư thật, tra sản phẩm của thẻ
 * trong danh mục của gian; tra ra thì bot trả lời về sản phẩm đó, không ra (hoặc thẻ không dùng được) thì như thật là chuyển nhân viên.
 * `found` null = lượt này không gửi thẻ danh mục.
 */
export async function resolveSharedCardAsk(extras: Pick<TryExtras, 'sharedCard'>, finder: CardProductFinder | null): Promise<{ cardText?: string; cardAskNote?: string; found: boolean | null }> {
  if (!extras.sharedCard) return { found: null };
  const ask = sharedCardAsk([extras.sharedCard]);
  if (!ask || !(await cardProductFound(ask.first, finder))) return { found: false };
  return { cardText: ask.line, cardAskNote: ask.note, found: true };
}

/** Dòng trong "Các bước" của Thử bot cho lượt gửi thẻ sản phẩm danh mục */
export const sharedCardStep = (found: boolean | null, switchOn: boolean): string => [
  `Thử như khi công tắc "Bot trả lời khi khách chỉ gửi thẻ sản phẩm" đã bật (công tắc thật đang ${switchOn ? 'BẬT' : 'TẮT'})`,
  found ? 'Thẻ có sản phẩm trong danh mục của gian: bot tra giá, tồn kho rồi trả lời' : 'Không tra ra sản phẩm của thẻ trong danh mục của gian: bot chuyển nhân viên như thật',
].join('. ');
