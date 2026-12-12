// Thẻ Messenger/Instagram (attachment template): đọc webhook, đọc kết quả Graph, dòng chữ cho AI, xem trước, nối đường dẫn sản phẩm, đọc bổ sung ở worker.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/index.js', () => ({ one: vi.fn(), query: vi.fn(), getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock('../src/server/api/draft-orders.js', () => ({ pageOf: vi.fn() }));
vi.mock('../src/server/api/send-products.js', () => ({ productUrl: (domain: string | null, v: { alias?: string | null; published?: boolean }) => (domain && v.alias && v.published !== false ? `https://${domain}/${v.alias}` : null) }));
vi.mock('../src/inbox/order-bot/index.js', () => ({ sapoClientFor: vi.fn() }));

import { fetchSharedCards } from '../src/channels/meta/graph-shares.js';
import { metaToInbound, parseMetaWebhook } from '../src/channels/meta/parse.js';
import { processInboxEvent, type InboxDeps } from '../src/inbox/responder.js';
import type { ConversationRow, InboxRepo } from '../src/inbox/repo.js';
import {
  cardsFromGraphMessage, cardsFromWebhookAttachments, isSharedCardLine, MAX_SHARED_CARDS, parseTemplatePayload, sharedCardsLine, sharedCardsPreview, storedSharedCards,
} from '../src/inbox/shared-cards.js';
import type { InboundMessage } from '../src/inbox/types.js';
import { withSharedCardUrls } from '../src/server/shared-card-urls.js';
import { pageOf } from '../src/server/api/draft-orders.js';
import { sapoClientFor } from '../src/inbox/order-bot/index.js';
import type { PageRow } from '../src/worker/repo.js';
import { aiRunner, makeFakes, PAGES } from './helpers/fakes.js';

const IMG = 'https://scontent.xx.fbcdn.net/v/t45/ghost.jpg?sig=abc';
const productEl = { id: '5551', retailer_id: '1234567', image_url: IMG, title: 'GHOST Whey Protein 2Lbs - Cereal Milk', subtitle: '1.350.000 ₫' };
const T = Date.parse('2026-12-11T01:51:00.000Z');
const webhook = (attachments: unknown[], over: Record<string, unknown> = {}) => ({
  object: 'page',
  entry: [{ id: 'PAGE', time: T, messaging: [{ sender: { id: 'PSID' }, recipient: { id: 'PAGE' }, timestamp: T, message: { mid: 'm_card', attachments, ...over } }] }],
});

describe('thẻ sản phẩm từ webhook', () => {
  it('payload.product.elements: tên, giá ở subtitle, ảnh, mã bên bán, mã catalog', () => {
    const cards = parseTemplatePayload({ product: { elements: [productEl] } });
    expect(cards).toEqual([{ kind: 'product', title: productEl.title, price: '1.350.000 ₫', image_url: IMG, retailer_id: '1234567', product_id: '5551' }]);
  });
  it('thẻ generic: dòng phụ, ảnh, đường dẫn mặc định; không có thì lấy nút web_url đầu tiên', () => {
    const cards = parseTemplatePayload({
      template_type: 'generic',
      elements: [
        { title: 'Whey A', subtitle: 'Giá: 1.000.000đ', image_url: IMG, default_action: { type: 'web_url', url: 'https://shop.example/a' }, buttons: [{ type: 'web_url', url: 'https://shop.example/b', title: 'Xem' }] },
        { title: 'Whey B', buttons: [{ type: 'postback', payload: 'x' }, { type: 'web_url', url: 'https://shop.example/b', title: 'Xem' }] },
      ],
    });
    expect(cards).toEqual([
      { kind: 'generic', title: 'Whey A', subtitle: 'Giá: 1.000.000đ', image_url: IMG, url: 'https://shop.example/a' },
      { kind: 'generic', title: 'Whey B', url: 'https://shop.example/b' },
    ]);
  });
  it('thiếu payload, payload lạ, phần tử không có tên: không có thẻ, không ném lỗi', () => {
    expect(parseTemplatePayload(undefined)).toEqual([]);
    expect(parseTemplatePayload('x')).toEqual([]);
    expect(parseTemplatePayload({ product: {} })).toEqual([]);
    expect(parseTemplatePayload({ product: { elements: [{ id: '1' }, null, 5] } })).toEqual([]);
    expect(cardsFromWebhookAttachments([{ type: 'template' }, { type: 'image', payload: { url: IMG } }, 'x'])).toEqual([]);
  });
  it('chỉ nhận https: ảnh và đường dẫn http, javascript:, có tài khoản đi kèm bị bỏ', () => {
    const [c] = parseTemplatePayload({ elements: [{ title: 'A', image_url: 'http://x.example/a.jpg', default_action: { url: 'javascript:alert(1)' }, buttons: [{ type: 'web_url', url: 'https://u:p@x.example/' }] }] });
    expect(c).toEqual({ kind: 'generic', title: 'A' });
  });
  it('quá nhiều phần tử: giữ tối đa, cắt chữ dài, bỏ ký tự điều khiển', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: String(i), title: `SP ${i}` }));
    expect(parseTemplatePayload({ product: { elements: many } })).toHaveLength(MAX_SHARED_CARDS);
    const [c] = parseTemplatePayload({ product: { elements: [{ title: `Tên\n\u0000${'x'.repeat(500)}`, retailer_id: 'a b<script>' }] } });
    expect(c!.title.length).toBeLessThanOrEqual(200);
    expect(c!.title).not.toMatch(/[\u0000-\u001f]/);
    expect(c!.retailer_id).toBeUndefined();
  });
  it('tin webhook giữ attachment template và thêm thẻ vào meta; thiếu payload thì không có meta thẻ', () => {
    const [withCard] = parseMetaWebhook(webhook([{ type: 'template', payload: { product: { elements: [productEl] } } }]), []);
    const inbound = metaToInbound(withCard!);
    expect(inbound.attachments).toEqual([{ type: 'template' }]);
    expect(inbound.text).toBe('');
    expect(inbound.meta.shared_cards).toEqual([expect.objectContaining({ title: productEl.title, price: '1.350.000 ₫', retailer_id: '1234567' })]);
    const [bare] = parseMetaWebhook(webhook([{ type: 'template' }]), []);
    expect(metaToInbound(bare!).meta).not.toHaveProperty('shared_cards');
  });
});

describe('thẻ từ Graph shares{template}', () => {
  const graph = { id: 'm_card', shares: { data: [{ template: { payload: { product: { elements: { data: [{ id: '5551', retailer_id: '1234567', image_url: IMG, name: 'GHOST Whey Protein 2Lbs', price: '1.350.000 ₫' }] } } } } }] } };
  it('đọc dạng { data: [...] } với name và price', () => {
    expect(cardsFromGraphMessage(graph)).toEqual([{ kind: 'product', title: 'GHOST Whey Protein 2Lbs', price: '1.350.000 ₫', image_url: IMG, retailer_id: '1234567', product_id: '5551' }]);
  });
  it('tin không có shares hoặc shares không có template: rỗng', () => {
    expect(cardsFromGraphMessage({ id: 'x', message: 'hi' })).toEqual([]);
    expect(cardsFromGraphMessage({ shares: { data: [{ link: 'https://x.example', name: 'a' }] } })).toEqual([]);
  });
  const cred = { credentialFor: async () => ({ token: 'tok', facebookPageId: 'P', imageGroupSend: null }) };
  const res = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('fetchSharedCards: ok kèm thẻ; hỏi đúng trường shares; token đi bằng header, không nằm trong URL', async () => {
    const fetchFn = vi.fn(res(graph));
    const out = await fetchSharedCards('PAGE', 'm_card', { ...cred, fetchFn });
    expect(out).toMatchObject({ ok: true, cards: [{ title: 'GHOST Whey Protein 2Lbs' }] });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(decodeURIComponent(url.search)).toContain('shares{link,name,description,template}');
    expect(url.toString()).not.toContain('tok');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });
  it('fetchSharedCards: lỗi hạn mức, không thấy tin, không có token, lỗi mạng', async () => {
    expect(await fetchSharedCards('P', 'm', { ...cred, fetchFn: res({ error: { code: 4, message: 'x' } }, 400) })).toEqual({ ok: false, reason: 'rate_limited' });
    expect(await fetchSharedCards('P', 'm', { ...cred, fetchFn: res({ error: { code: 100, message: 'x' } }, 400) })).toEqual({ ok: false, reason: 'not_found' });
    expect(await fetchSharedCards('P', 'm', { credentialFor: async () => null })).toEqual({ ok: false, reason: 'no_credential' });
    expect(await fetchSharedCards('P', 'm', { ...cred, fetchFn: (async () => { throw new Error('x'); }) as unknown as typeof fetch })).toEqual({ ok: false, reason: 'graph_error' });
  });
});

describe('dòng chữ cho AI và dòng xem trước', () => {
  const [c] = parseTemplatePayload({ product: { elements: [productEl] } });
  it('thẻ sản phẩm của khách và của shop', () => {
    expect(sharedCardsLine([c!], true)).toBe('[Khách gửi thẻ sản phẩm: GHOST Whey Protein 2Lbs - Cereal Milk, giá 1.350.000 ₫]');
    expect(sharedCardsLine([c!], false)).toMatch(/^\[Shop gửi thẻ sản phẩm: /);
    expect(isSharedCardLine(sharedCardsLine([c!], true))).toBe(true);
    expect(isSharedCardLine('Khách gửi thẻ gì đó')).toBe(false);
  });
  it('nhiều thẻ: tối đa 3 thẻ rồi ghi số còn lại; thẻ generic dùng dòng phụ', () => {
    const many = parseTemplatePayload({ elements: Array.from({ length: 5 }, (_, i) => ({ title: `T${i}`, subtitle: `s${i}` })) });
    expect(sharedCardsLine(many, true)).toBe('[Khách gửi thẻ: T0, s0; thẻ: T1, s1; thẻ: T2, s2 (và 2 thẻ khác)]');
    expect(sharedCardsLine([], true)).toBe('');
  });
  it('xem trước ghi "Thẻ sản phẩm: <tên>"; không có thẻ thì rỗng để dùng nhãn cũ', () => {
    expect(sharedCardsPreview([c!])).toBe('Thẻ sản phẩm: GHOST Whey Protein 2Lbs - Cereal Milk');
    expect(sharedCardsPreview([])).toBe('');
  });
  it('dữ liệu lưu hỏng không lọt ra: lọc lại khi đọc', () => {
    expect(storedSharedCards(null)).toEqual([]);
    expect(storedSharedCards([{ kind: 'product', title: 'A', image_url: 'http://x/a.jpg', url: 'https://ok.example/p' }, { nope: 1 }])).toEqual([{ kind: 'product', title: 'A', url: 'https://ok.example/p' }]);
  });
});

describe('nối đường dẫn sản phẩm từ mã bên bán', () => {
  const sapo = (catalog: unknown[]) => ({ storeDomain: async () => 'shop.example', listCatalog: async () => catalog });
  const card = (over: Record<string, unknown>) => ({ kind: 'product', title: 'A', ...over });
  beforeEach(() => {
    vi.mocked(pageOf).mockReset();
    vi.mocked(sapoClientFor).mockReset();
    vi.mocked(pageOf).mockResolvedValue({ price_source: 'sapo', price_config_enc: 'enc' } as never);
  });
  it('mã khớp biến thể (theo mã biến thể hoặc SKU): có đường dẫn; không khớp: không có; thẻ đã có url giữ nguyên', async () => {
    vi.mocked(sapoClientFor).mockReturnValue(sapo([
      { variant_id: '1234567', sku: 'GH-1', alias: 'ghost-whey', published: true },
      { variant_id: '999', sku: 'SKU-9', alias: 'khac', published: true },
      { variant_id: '555', sku: 'GH-5', alias: 'chua-dang-web', published: false },
    ]) as never);
    const [m] = await withSharedCardUrls(1, [{ shared_cards: [card({ retailer_id: '1234567' }), card({ retailer_id: 'SKU-9' }), card({ retailer_id: 'khong-co' }), card({ retailer_id: '555' }), card({ retailer_id: '1234567', url: 'https://own.example/x' })] }]);
    expect((m!.shared_cards as { url?: string }[]).map((c) => c.url)).toEqual(['https://shop.example/ghost-whey', 'https://shop.example/khac', undefined, undefined, 'https://own.example/x']);
  });
  it('gian không nối Sapo, hoặc Sapo lỗi: giữ nguyên thẻ, không ném lỗi, không gọi Sapo khi mọi thẻ đã có url', async () => {
    vi.mocked(sapoClientFor).mockReturnValue(null);
    const out1 = await withSharedCardUrls(1, [{ shared_cards: [card({ retailer_id: '1' })] }]);
    expect((out1[0]!.shared_cards as unknown[])[0]).not.toHaveProperty('url');
    vi.mocked(sapoClientFor).mockReturnValue({ storeDomain: async () => { throw new Error('sapo'); }, listCatalog: async () => [] } as never);
    expect(await withSharedCardUrls(1, [{ shared_cards: [card({ retailer_id: '1' })] }])).toHaveLength(1);
    vi.mocked(pageOf).mockClear();
    await withSharedCardUrls(1, [{ shared_cards: [card({ url: 'https://a.example/' })] }, {}]);
    expect(pageOf).not.toHaveBeenCalled();
  });
});

describe('worker đọc bổ sung thẻ khi webhook không kèm payload', () => {
  const AT = '2026-12-11T01:51:00.000Z';
  const msg = (over: Partial<InboundMessage>): InboundMessage => ({
    channel: 'meta', account: 'page-gvdd', platform: 'facebook', source: 'inbox', conversationId: 'm:psid-1', messageId: 'mid-1', sender: 'customer',
    text: '', attachments: [{ type: 'template' }], customerId: 'psid-1', customerName: 'Lan', at: AT, meta: {}, dedupeKey: 'meta:mid-1', ...over,
  } as InboundMessage);
  const page: PageRow = { ...PAGES.fb_auto!, channel_kind: 'meta', order_bot: false, bot: { id: 1, name: 'Bot', brand: 'Gymplaza', price_source: 'sapo', price_config_enc: 'enc' } };
  function run(payload: InboundMessage, sharedCards: InboxDeps['sharedCards'], inserted = true) {
    const f = makeFakes({ pages: [page] });
    const conv: ConversationRow = { id: 50, page_id: 1, external_id: 'm:psid-1', source: 'inbox', customer_name: 'Lan', status: 'staff', draft_turn_id: null, customer_avatar_at: AT };
    const inbox = {
      ingest: async () => ({ conv, inserted, messageId: 9 }), customerMessageHandled: async () => false, startWaiting: async () => undefined, setStatus: async () => true, setCustomerProfile: async () => undefined,
    } as unknown as InboxRepo;
    const d: InboxDeps = { repo: f.deps.repo, inbox, send: vi.fn(), runAi: aiRunner('price_ok'), priceSourceFor: f.deps.priceSourceFor, now: () => new Date(AT), log: () => undefined, ...(sharedCards ? { sharedCards } : {}) };
    return processInboxEvent({ id: 1, dedupe_key: 'k', pancake_page_id: page.pancake_page_id, event_type: 'inbox', attempts: 1, payload } as never, d);
  }
  it('tin template mới không có thẻ: hỏi một lần với đúng mã tin và tài khoản', async () => {
    const sharedCards = vi.fn(async () => undefined);
    await run(msg({}), sharedCards);
    expect(sharedCards).toHaveBeenCalledWith({ messageRowId: 9, account: 'page-gvdd', messageId: 'mid-1' });
  });
  it('không hỏi khi webhook đã kèm thẻ, tin không phải template, tin trùng, tin của bot, hoặc bình luận', async () => {
    const sharedCards = vi.fn(async () => undefined);
    await run(msg({ meta: { shared_cards: [{ kind: 'product', title: 'A' }] } }), sharedCards);
    await run(msg({ attachments: [{ type: 'image' }] }), sharedCards);
    await run(msg({}), sharedCards, false);
    await run(msg({ sender: 'bot' }), sharedCards);
    await run(msg({ source: 'comment' }), sharedCards);
    expect(sharedCards).not.toHaveBeenCalled();
  });
  it('đọc Graph lỗi hoặc treo thì tin vẫn được xử lý bình thường', async () => {
    const failing = vi.fn(async () => { throw new Error('graph'); });
    await expect(run(msg({}), failing)).resolves.toMatchObject({ status: 'done' });
    vi.useFakeTimers();
    try {
      const hang = vi.fn(() => new Promise<never>(() => undefined));
      const p = run(msg({}), hang);
      await vi.advanceTimersByTimeAsync(8_000);
      await expect(p).resolves.toMatchObject({ status: 'done' });
    } finally {
      vi.useRealTimers();
    }
  });
});
