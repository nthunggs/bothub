import { describe, expect, it } from 'vitest';
import { loadSeedKb } from './helpers/fakes.js';
import { matchTemplate } from '../src/worker/template-match.js';

const kb = loadSeedKb();

describe('matchTemplate', () => {
  it('khớp câu hỏi giờ làm kể cả viết không dấu', () => {
    expect(matchTemplate('shop mấy giờ mở cửa vậy', kb)?.item.title).toContain('mấy giờ');
    expect(matchTemplate('shop may gio mo cua vay', kb)?.item.title).toContain('mấy giờ');
  });
  it('khớp ship, thanh toán, đổi trả', () => {
    expect(matchTemplate('ship bao lâu và phí ship bao nhiêu vậy', kb)?.item.title).toContain('Ship');
    expect(matchTemplate('thanh toán cod hay chuyển khoản được không', kb)?.item.title).toContain('Thanh toán');
    expect(matchTemplate('chính sách đổi trả bảo hành thế nào', kb)?.item.title).toContain('đổi trả');
  });
  it('không khớp khi chỉ trúng 1 từ khoá', () => {
    expect(matchTemplate('hàng có chính hãng không', kb)).toBeNull();
  });
  it('câu dài lan man về giá thì để AI', () => {
    expect(matchTemplate('whey gold standard 5 lbs giá bao nhiêu và còn vị chocolate không', kb)).toBeNull();
  });
  it('chỉ lấy dòng section template', () => {
    expect(matchTemplate('mấy giờ mở cửa', kb.filter((i) => i.section !== 'template'))).toBeNull();
  });
});
