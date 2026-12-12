// Lọc ngôn ngữ trên máy: tin tiếng Việt (có dấu, không dấu) không được gọi AI; tin nước ngoài thì gọi.
import { describe, expect, it } from 'vitest';
import { classifyText, needsInboundTranslation } from '../src/lib/translate/lang-filter.js';

const VI_ACCENTED = [
  'Shop ơi cho mình hỏi sản phẩm này còn hàng không ạ',
  'Giá bao nhiêu vậy bạn',
  'Mình muốn đặt 2 hộp whey protein',
  'Dạ em cảm ơn shop nhiều',
  'Khi nào hàng về vậy shop?',
  'Cho mình xin địa chỉ cửa hàng với',
  'Hàng còn không',
  'Có ship về Đà Nẵng không bạn',
  'Mình chuyển khoản rồi nhé',
  'Sản phẩm này dùng như thế nào ạ?',
  'Bên mình có bảo hành không',
  'Ok shop, mình lấy size M nhé',
  'Cho em hỏi giá combo này với ạ',
  'Đơn hàng của mình bao giờ giao vậy',
  'Mình muốn đổi trả hàng',
  'Tư vấn giúp mình với',
  'Mai mình qua lấy được không',
  'Bạn gửi mình số tài khoản nhé',
  'Có khuyến mãi gì không shop',
  'Cảm ơn bạn',
  'Dạ',
  'Vâng ạ',
  'Hôm nay còn hàng không',
  'Mình ở Hà Nội',
  'Tuần sau mình đặt nhé',
];
const VI_PLAIN = [
  'shop oi cho minh hoi san pham nay con hang khong a',
  'gia bao nhieu vay ban',
  'minh muon dat 2 hop whey',
  'cam on shop nhieu nhe',
  'khi nao hang ve vay shop',
  'cho minh xin dia chi cua hang voi',
  'hang con khong',
  'co ship ve da nang khong ban',
  'minh chuyen khoan roi nhe',
  'san pham nay dung nhu the nao a',
  'ben minh co bao hanh khong',
  'ok shop minh lay size M nhe',
  'cho em hoi gia combo nay voi a',
  'don hang cua minh bao gio giao vay',
  'minh muon doi tra hang',
  'tu van giup minh voi',
  'mai minh qua lay duoc khong',
  'ban gui minh so tai khoan nhe',
  'co khuyen mai gi khong shop',
  'cam on ban',
  'dat hang giup minh nhe',
  'em muon mua cai nay',
  'bao nhieu tien vay shop',
  'giao hang trong bao lau a',
  'minh can tu van ve san pham cho nguoi moi tap',
];
const SKIP = ['', '   ', '123456', '👍', '😊😊', 'https://example.com/abc', 'a', 'XL', '0901234567', 'ok', '!!!', 'SKU-123 M'];
const FOREIGN: [string, string][] = [
  ['Hello, do you have this in stock?', 'latin'],
  ['How much is the shipping to Singapore?', 'latin'],
  ['Can I get a discount for ten units', 'latin'],
  ['Thanks for your reply, I will order tomorrow', 'latin'],
  ['Bonjour, je voudrais commander deux boîtes', 'latin'],
  ['Hola, cuánto cuesta el envío', 'latin'],
  ['Berapa harga produk ini', 'latin'],
  ['Guten Tag, ist das Produkt noch verfügbar', 'latin'],
  ['Olá, quanto custa a entrega', 'latin'],
  ['这个产品还有货吗？', 'han'],
  ['请问多少钱', 'han'],
  ['你好，我想订购两盒', 'han'],
  ['안녕하세요 재고 있나요', 'hangul'],
  ['배송은 얼마나 걸리나요?', 'hangul'],
  ['こんにちは、在庫はありますか', 'kana'],
  ['ありがとうございます', 'kana'],
  ['สวัสดีค่ะ สินค้ายังมีไหม', 'thai'],
  ['ราคาเท่าไหร่คะ', 'thai'],
  ['Здравствуйте, товар есть в наличии?', 'cyrillic'],
  ['مرحبا هل المنتج متوفر', 'arabic'],
  ['Thanks shop', 'latin'],
  ['Hello', 'latin'],
];

describe('lọc ngôn ngữ trên máy', () => {
  it.each(VI_ACCENTED)('tiếng Việt có dấu, không gọi AI: %s', (t) => {
    expect(needsInboundTranslation(t)).toBe(false);
  });
  it.each(VI_PLAIN)('tiếng Việt không dấu, không gọi AI: %s', (t) => {
    expect(needsInboundTranslation(t)).toBe(false);
  });
  it('đủ 50 câu tiếng Việt mẫu', () => {
    expect(VI_ACCENTED.length + VI_PLAIN.length).toBeGreaterThanOrEqual(50);
  });
  it.each(SKIP)('tin quá ngắn, số, emoji, link: bỏ qua %j', (t) => {
    expect(classifyText(t).kind).toBe('skip');
  });
  it.each(FOREIGN)('tin nước ngoài thì gọi AI: %s', (t, script) => {
    expect(classifyText(t)).toEqual({ kind: 'foreign', script });
  });
  it('tin tiếng Việt kèm link vẫn là tiếng Việt', () => {
    expect(needsInboundTranslation('Mình xem cái này https://shopee.vn/abc-i.1.2 giá bao nhiêu vậy bạn')).toBe(false);
  });
  it('tin Anh kèm tên sản phẩm tiếng Việt vẫn dịch', () => {
    expect(needsInboundTranslation('Do you ship to Hanoi? I want Whey Gold')).toBe(true);
  });
});
