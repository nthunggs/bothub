// Đồng bộ đánh giá page Facebook: đọc dữ liệu Graph, phân trang, giới hạn 500, lỗi quyền. Dùng fetch giả, không gọi Meta thật.
import { describe, expect, it } from 'vitest';
import { fetchPageReviews, parseReview, REVIEW_MAX_PER_PAGE, reviewTotals } from '../src/worker/page-reviews.js';

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const item = (i: number) => ({ created_time: `2026-11-10T02:${String(i % 60).padStart(2, '0')}:00+0000`, recommendation_type: i % 2 ? 'negative' : 'positive', review_text: `ý kiến ${i}`, reviewer: { name: `Khách ${i}` } });

describe('parseReview', () => {
  it('đọc đủ trường, cắt độ dài, tạo dấu vân ổn định', () => {
    const a = parseReview({ created_time: '2026-11-10T02:00:00+0000', recommendation_type: 'positive', review_text: '  Tốt lắm  ', reviewer: { name: 'An' }, rating: 5 })!;
    expect(a).toMatchObject({ recommendation: 'positive', text: 'Tốt lắm', reviewer: 'An', rating: 5, createdAt: Date.parse('2026-11-10T02:00:00Z') });
    expect(parseReview({ created_time: '2026-11-10T02:00:00+0000', recommendation_type: 'positive', review_text: 'Tốt lắm', reviewer: { name: 'An' } })!.externalId).toBe(a.externalId);
    expect(parseReview({ created_time: '2026-11-10T02:00:00+0000', review_text: 'Tốt lắm', reviewer: { name: 'Bình' } })!.externalId).not.toBe(a.externalId);
  });
  it('bỏ mục hỏng, giá trị lạ về null', () => {
    expect(parseReview(null)).toBeNull();
    expect(parseReview({ review_text: 'không có giờ' })).toBeNull();
    expect(parseReview({ created_time: 'không phải ngày' })).toBeNull();
    expect(parseReview({ created_time: '2026-11-10T02:00:00+0000', recommendation_type: 'lạ', rating: 9 })).toMatchObject({ recommendation: null, rating: null, text: null, reviewer: null });
  });
});

describe('reviewTotals', () => {
  it('đếm tổng, đề xuất, không đề xuất và đánh giá chấm sao; không mang tên hay nội dung', () => {
    const rows = [
      parseReview({ created_time: '2016-03-01T02:00:00+0000', rating: 5, review_text: 'tốt', reviewer: { name: 'An' } })!,
      parseReview({ created_time: '2017-03-01T02:00:00+0000', rating: 2, reviewer: { name: 'Bình' } })!,
      parseReview({ created_time: '2022-03-01T02:00:00+0000', recommendation_type: 'positive', reviewer: { name: 'Chi' } })!,
      parseReview({ created_time: '2023-03-01T02:00:00+0000', recommendation_type: 'negative', reviewer: { name: 'Dũng' } })!,
      parseReview({ created_time: '2024-03-01T02:00:00+0000', reviewer: { name: 'Em' } })!, // không chấm sao, không đề xuất
    ];
    const t = reviewTotals(rows);
    expect(t).toEqual({ total: 5, positive: 1, negative: 1, rated: 2, ratingSum: 7 });
    expect(reviewTotals([])).toEqual({ total: 0, positive: 0, negative: 0, rated: 0, ratingSum: 0 });
  });
});

describe('fetchPageReviews', () => {
  it('đi theo con trỏ phân trang, gửi token bằng header, không đưa token lên URL', async () => {
    const calls: { url: URL; auth: string | null }[] = [];
    const fetchFn = (async (url: URL, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get('Authorization') });
      return calls.length === 1 ? json({ data: [item(1), item(2)], paging: { cursors: { after: 'CUR1' }, next: 'https://x' } }) : json({ data: [item(3)], paging: { cursors: { after: 'CUR2' } } });
    }) as typeof fetch;
    const r = await fetchPageReviews('123', 'tok-secret-123', fetchFn);
    expect(r).toMatchObject({ status: 'ok', detail: null, capped: false }); // đã lấy hết đánh giá của page
    expect(r.rows).toHaveLength(3);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.pathname).toMatch(/\/123\/ratings$/);
    expect(calls[0]!.url.searchParams.get('limit')).toBe('100');
    expect(calls[0]!.url.searchParams.get('fields')).toBe('created_time,recommendation_type,review_text,reviewer{name},rating');
    expect(calls[1]!.url.searchParams.get('after')).toBe('CUR1');
    expect(calls.every((c) => c.auth === 'Bearer tok-secret-123' && !c.url.search.includes('tok-secret-123'))).toBe(true);
  });

  it('dừng ở 500 đánh giá mỗi page dù Meta còn trang tiếp', async () => {
    let n = 0;
    const fetchFn = (async () => {
      const base = n++ * 100;
      return json({ data: Array.from({ length: 100 }, (_, i) => item(base + i)), paging: { cursors: { after: `C${n}` }, next: 'https://x' } });
    }) as typeof fetch;
    const r = await fetchPageReviews('123', 't', fetchFn);
    expect(r.rows).toHaveLength(REVIEW_MAX_PER_PAGE);
    expect(n).toBe(5);
    expect(r.capped).toBe(true); // chưa phải toàn bộ: số đếm mọi thời gian chỉ là mức tối thiểu
  });

  it('lỗi quyền: báo no_permission, không ném lỗi, giữ phần đã lấy', async () => {
    let n = 0;
    const fetchFn = (async () => (++n === 1 ? json({ data: [item(1)], paging: { cursors: { after: 'C' }, next: 'https://x' } }) : json({ error: { code: 200, message: 'bí mật của Meta' } }, 403))) as typeof fetch;
    const r = await fetchPageReviews('123', 't', fetchFn);
    expect(r.status).toBe('no_permission');
    expect(r.rows).toHaveLength(1);
    expect(r.detail).not.toContain('bí mật của Meta');
    const expired = await fetchPageReviews('123', 't', (async () => json({ error: { code: 190 } }, 400)) as typeof fetch);
    expect(expired).toMatchObject({ status: 'no_permission', rows: [] });
  });

  it('mạng đứt hoặc phản hồi lạ: status error, không ném lỗi', async () => {
    expect(await fetchPageReviews('1', 't', (async () => { throw new Error('boom'); }) as typeof fetch)).toMatchObject({ status: 'error', rows: [] });
    expect(await fetchPageReviews('1', 't', (async () => new Response('<html>', { status: 502 })) as typeof fetch)).toMatchObject({ status: 'error' });
    expect(await fetchPageReviews('1', 't', (async () => json({ error: { code: 1 } }, 500)) as typeof fetch)).toMatchObject({ status: 'error' });
  });
});
