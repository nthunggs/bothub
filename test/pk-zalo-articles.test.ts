// Bài viết Zalo OA cho màn Bài viết: gọi cầu nối đúng đường dẫn và chữ ký, chuẩn hoá kết quả, đệm, lời báo khi Zalo từ chối.
import { beforeEach, describe, expect, it } from 'vitest';
import { verifyBridge } from '../src/channels/bridge/signature';
import { clearZaloArticlesCache, zaloArticleInfo, zaloArticles, zaloArticleSetComment, zaloArticlesReason, ZALO_ARTICLES_TTL_MS } from '../src/server/pk-posts/zalo-articles';

const SECRET = process.env.BRIDGE_ZALO_SECRET!;
const q = { pageId: 9, account: 'oa_shop', type: 'normal' as const, offset: 0, limit: 20 };

function stub(body: unknown, status = 200) {
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), headers: init?.headers as Record<string, string> });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe('bài viết Zalo OA', () => {
  beforeEach(() => clearZaloArticlesCache());

  it('gọi cầu nối, ký trên đường dẫn kèm query, chuẩn hoá và chỉ nhận địa chỉ https của Zalo', async () => {
    const s = stub({ ok: true, total: 3, articles: [
      { id: 'a1', type: 'normal', title: 'Bài một', status: 'show', views: 12, shares: 2, created_at: '2026-12-01T03:00:00.000Z', updated_at: null, thumb: 'https://zalo-article-photo.zadn.vn/x', url: 'https://rd.zapps.vn/detail/1' },
      { id: 'a2', type: 'video', title: 'Video', status: 'hide', thumb: 'https://evil.example/x.jpg', url: 'http://rd.zapps.vn/khong-https' },
      { title: 'thiếu mã' },
    ] });
    const r = await zaloArticles(q, s.fetchFn);
    expect(r).toEqual({ ok: true, total: 3, articles: [
      { id: 'a1', type: 'normal', title: 'Bài một', status: 'show', views: 12, shares: 2, created_at: '2026-12-01T03:00:00.000Z', updated_at: null, thumb: 'https://zalo-article-photo.zadn.vn/x', url: 'https://rd.zapps.vn/detail/1' },
      { id: 'a2', type: 'video', title: 'Video', status: 'hide', views: 0, shares: 0, created_at: null, updated_at: null, thumb: null, url: null },
    ] });
    const call = s.calls[0]!;
    expect(call.url.pathname + call.url.search).toBe('/internal/bot/articles?source=zalo_oa&account=oa_shop&offset=0&limit=20&type=normal');
    expect(verifyBridge(SECRET, call.headers['X-Bot-Timestamp'] ?? call.headers['x-bot-timestamp'], call.headers['X-Bot-Signature'] ?? call.headers['x-bot-signature'], call.url.pathname + call.url.search)).toBe(true);
  });

  it('đệm kết quả lấy được 5 phút; lỗi không đệm', async () => {
    const ok = stub({ ok: true, total: 0, articles: [] });
    await zaloArticles(q, ok.fetchFn, 1000);
    await zaloArticles(q, ok.fetchFn, 1000 + ZALO_ARTICLES_TTL_MS - 1);
    expect(ok.calls).toHaveLength(1);
    await zaloArticles(q, ok.fetchFn, 1000 + ZALO_ARTICLES_TTL_MS + 1);
    expect(ok.calls).toHaveLength(2);
    clearZaloArticlesCache();
    const bad = stub({ ok: false, error: 'platform_rejected', retryable: false, code: -224, message: 'The OA needs to upgrade OA Tier Package to use this feature' });
    const r = await zaloArticles(q, bad.fetchFn);
    expect(r).toEqual({ ok: false, reason: 'Zalo từ chối (mã -224): gói dịch vụ hiện tại của OA chưa có tính năng này (cần nâng cấp gói OA)' });
    // Mã chưa biết: đưa nguyên câu báo của Zalo
    expect(zaloArticlesReason('platform_rejected', -999, 'Something new')).toBe('Zalo từ chối (mã -999): Zalo báo "Something new"');
    await zaloArticles(q, bad.fetchFn);
    expect(bad.calls).toHaveLength(2);
  });

  it('cầu nối chưa có lệnh đọc bài (404) và các lỗi khác có lời báo dễ hiểu', async () => {
    const r = await zaloArticles(q, stub({}, 404).fetchFn);
    expect(r).toEqual({ ok: false, reason: 'cầu nối Zalo chưa hỗ trợ đọc bài viết (cần cập nhật cầu nối)' });
    expect(zaloArticlesReason('reauth_required', null)).toContain('cấp quyền lại');
    expect(zaloArticlesReason('account_not_enabled', null)).toContain('chưa kết nối');
    expect(zaloArticlesReason(null, null)).toBe('cầu nối Zalo chưa trả được bài viết');
  });

  it('bình luận của bài: đọc trạng thái (GET ký trên đường dẫn), đổi (POST ký trên thân), bài không sửa được có lời báo', async () => {
    const info = stub({ ok: true, article: { id: 'abcdef123456', type: 'normal', title: 'Bài', comment: 'hide', editable: true, blocked: null } });
    expect(await zaloArticleInfo('oa_shop', 'abcdef123456', info.fetchFn)).toEqual({ ok: true, article: { id: 'abcdef123456', type: 'normal', title: 'Bài', comment: 'hide', editable: true, blocked: null } });
    const g = info.calls[0]!;
    expect(g.url.pathname + g.url.search).toBe('/internal/bot/article?source=zalo_oa&account=oa_shop&id=abcdef123456');
    expect(verifyBridge(SECRET, g.headers['X-Bot-Timestamp'], g.headers['X-Bot-Signature'], g.url.pathname + g.url.search)).toBe(true);

    const bodies: string[] = [];
    const post = (async (_u: URL | string, init?: RequestInit) => { bodies.push(String(init?.body)); const h = init?.headers as Record<string, string>; expect(verifyBridge(SECRET, h['X-Bot-Timestamp'], h['X-Bot-Signature'], String(init?.body))).toBe(true); return new Response(JSON.stringify({ ok: true, comment: 'show', changed: true })); }) as typeof fetch;
    expect(await zaloArticleSetComment('oa_shop', 'abcdef123456', 'show', post)).toEqual({ ok: true, comment: 'show', changed: true });
    expect(JSON.parse(bodies[0]!)).toEqual({ source: 'zalo_oa', account: 'oa_shop', id: 'abcdef123456', comment: 'show' });

    const locked = stub({ ok: false, error: 'not_editable', retryable: false, message: 'bài video: Zalo không trả đủ nội dung để gửi lại' });
    expect(await zaloArticleSetComment('oa_shop', 'abcdef123456', 'hide', locked.fetchFn)).toEqual({ ok: false, reason: 'bài này không đổi bình luận qua API được (bài video: Zalo không trả đủ nội dung để gửi lại). Đổi trong OA Manager của Zalo' });
  });
});
