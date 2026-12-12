// Dữ liệu giả cho bản demo (người duyệt app của TikTok, Meta). Chỉ chạy khi DEMO_MODE=true.
//   node dist/db/seed-demo.js seed                 → bot + sổ tay mẫu, 3 gian demo, tài khoản người duyệt, ~10 hội thoại giả
//   node dist/db/seed-demo.js inject <gian> "<tin>" → thêm một tin khách giả (để quay video: tin tới → bot soạn nháp)
// Tin giả đi đúng đường thật: ghi vào hàng chờ, worker soạn nháp bằng câu mẫu trong sổ tay.
// Mật khẩu người duyệt đọc từ DEMO_REVIEWER_PASSWORD, không in ra.
import { env } from '../config.js';
import { hashPassword } from '../lib/crypto.js';
import type { InboundMessage } from '../inbox/types.js';
import { seedKb } from './seed-kb.js';
import { closeDb, one, query } from './index.js';

const PAGES = [
  { key: 'shopee', channel: 'shopee', account: 'demo-shopee', name: 'Gian demo Shopee', platform: 'shopee', source: 'inbox', code: 'SP·DEMO' },
  { key: 'tiktok', channel: 'tiktok', account: 'shop:demo-tiktok', name: 'Gian demo TikTok Shop', platform: 'tiktok_shop', source: 'inbox', code: 'TTS·DEMO' },
  { key: 'facebook', channel: 'meta', account: '900000000000001', name: 'Page demo Facebook', platform: 'facebook', source: 'inbox', code: 'FB·DEMO' },
  { key: 'zalo', channel: 'zalo', account: 'oa_demo', name: 'Zalo OA demo', platform: 'zalo_oa', source: 'inbox', code: 'ZL·DEMO' },
] as const;
type PageKey = (typeof PAGES)[number]['key'];

// [gian, mã khách, tên, tin, phút trước, người gửi]
const SAMPLE: [PageKey, string, string, string, number, InboundMessage['sender']][] = [
  ['shopee', 'b-101', 'Minh Anh', 'Shop ơi phí ship bao nhiêu, ship bao lâu thì nhận ạ?', 95, 'customer'],
  ['shopee', 'b-102', 'Hoàng Nam', 'Whey này hàng chính hãng hay hàng giả vậy shop?', 80, 'customer'],
  ['shopee', 'b-103', 'Thu Trang', 'Đơn của mình giao bị móp hộp, đổi được không?', 70, 'customer'],
  ['shopee', 'b-103', 'Thu Trang', 'Dạ chị gửi giúp em ảnh hộp và mã đơn, em đổi hộp mới cho chị ạ', 66, 'staff'],
  ['tiktok', 't-201', 'Quốc Bảo', 'Thanh toán COD hay chuyển khoản được shop?', 60, 'customer'],
  ['tiktok', 't-202', 'Lan Phương', 'Shop mở cửa mấy giờ, giờ làm việc thế nào ạ?', 45, 'customer'],
  ['tiktok', 't-203', 'Đức Huy', 'Mình tập buổi tối thì uống pre-workout lúc mấy giờ là hợp?', 30, 'customer'],
  ['facebook', 'f-301', 'Ngọc Hân', 'Chính sách đổi trả, hoàn tiền bên mình thế nào ạ?', 20, 'customer'],
  ['facebook', 'f-302', 'Tuấn Kiệt', 'Có giao hàng nhanh trong ngày ở Hà Nội không?', 12, 'customer'],
  ['facebook', 'f-303', 'Bảo Ngọc', 'Hàng này có hàng giả nhiều không, sao biết hàng thật?', 5, 'customer'],
];

// Dữ liệu thêm cho giao diện kiểu Pancake (thêm 02/12/2026): bình luận theo bài viết, tin có số điện thoại, gian Zalo OA.
// [gian, mã khách, tên, tin, phút trước, người gửi, mã bài viết (null = tin nhắn)]
const EXTRA: [PageKey, string, string, string, number, InboundMessage['sender'], string | null][] = [
  ['facebook', 'f-401', 'Hải Yến', 'Giá ISO100 hộp 5lbs bao nhiêu vậy shop?', 300, 'customer', '900000000000001_7001'],
  ['facebook', 'f-402', 'Văn Long', 'Ib em nhé, sđt 0912 345 678', 280, 'customer', '900000000000001_7001'],
  ['facebook', 'f-403', 'Thảo Vy', 'Còn vị chocolate không ạ', 240, 'customer', '900000000000001_7001'],
  ['facebook', 'f-404', 'Minh Khoa', 'Gym ở Đà Nẵng mua đâu được ạ, 0987.654.321', 200, 'customer', '900000000000001_7002'],
  ['facebook', 'f-405', 'Phương Linh', 'Có ship tỉnh không shop', 150, 'customer', '900000000000001_7002'],
  ['facebook', 'f-406', 'Đăng Khoa', 'Bên mình có nhận làm đại lý không, gọi mình 0900 000 002 nhé', 90, 'customer', null],
  ['shopee', 'b-104', 'Kim Ngân', 'Đơn 2411DEMO giao chưa vậy shop?', 50, 'customer', null],
  ['zalo', 'z-501', 'Anh Tú', 'Chào shop, cho mình hỏi giá sỉ Dymatize ISO100', 40, 'customer', null],
  ['zalo', 'z-502', 'Chị Mai', 'Email mình là mai.demo@example.com, gửi giúp bảng giá', 25, 'customer', null],
  ['zalo', 'z-502', 'Chị Mai', 'Dạ em gửi chị bảng giá qua email trong hôm nay ạ', 20, 'staff', null],
];

function requireDemo(): void {
  if (!env().DEMO_MODE) throw new Error('Chỉ chạy được trên bản demo (DEMO_MODE=true)');
}

async function queue(pageKey: PageKey, customerId: string, name: string, text: string, minutesAgo: number, sender: InboundMessage['sender'], postId: string | null = null): Promise<void> {
  const p = PAGES.find((x) => x.key === pageKey)!;
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const messageId = `demo-${pageKey}-${customerId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // Bình luận Meta: một hội thoại cho mỗi luồng bình luận (c:<id>), như webhook thật
  const conversationId = postId ? `c:${postId}_${customerId}` : p.channel === 'meta' ? `m:${customerId}` : `demo-conv-${customerId}`;
  const m: InboundMessage = {
    channel: p.channel, account: p.account, platform: p.platform, source: postId ? 'comment' : p.source, conversationId, messageId, sender, text, attachments: [],
    customerId: sender === 'customer' ? customerId : null, customerName: sender === 'customer' ? name : null, at, meta: postId ? { post_id: postId } : {}, dedupeKey: `demo:${messageId}`,
  };
  await query(
    `INSERT INTO events (dedupe_key, pancake_page_id, event_type, payload, status) VALUES ($1, $2, 'inbox', $3::jsonb, 'queued')`,
    [m.dedupeKey, `${p.channel}:${p.account}`, JSON.stringify(m)],
  );
}

const DEMO_QUICK_REPLIES: [string, string][] = [
  ['chao', 'Dạ em chào {ten}, em là {toi} bên {gian} ạ. {ten} cần em hỗ trợ gì ạ?'],
  ['ship', 'Dạ đơn nội thành giao trong 1 đến 2 ngày, tỉnh khác 2 đến 4 ngày {ten} nhé.'],
  ['doi-tra', 'Dạ sản phẩm còn nguyên tem, chưa mở nắp thì {gian} hỗ trợ đổi trong 7 ngày ạ.'],
  ['cam-on', 'Dạ em cảm ơn {ten} đã ủng hộ {gian}. Cần gì thêm {ten} cứ nhắn em nhé.'],
];
const DEMO_LABELS: [string, number][] = [
  ['Khách sỉ', 1],
  ['Hỏi giá', 2],
  ['Khiếu nại', 3],
  ['Đã chốt đơn', 0],
];

async function seed(): Promise<void> {
  const { botId } = await seedKb('Gymplaza');
  for (const p of PAGES) {
    await query(
      `INSERT INTO pages (pancake_page_id, name, platform, bot_id, channel_kind, external_id, enabled, mode_inbox, mode_comment, code)
       VALUES ($1,$2,$3,$4,$5,$6,true,'draft','draft',$7) ON CONFLICT (pancake_page_id) DO UPDATE SET code = COALESCE(pages.code, EXCLUDED.code)`,
      [`${p.channel}:${p.account}`, p.name, p.platform, botId, p.channel, p.account, p.code],
    );
  }
  const pw = process.env.DEMO_REVIEWER_PASSWORD ?? '';
  if (pw.length < 10) throw new Error('Thiếu DEMO_REVIEWER_PASSWORD (ít nhất 10 ký tự)');
  await query(
    `INSERT INTO users (username, display_name, role, password_hash) VALUES ('reviewer', 'Reviewer', 'reviewer', $1)
     ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, active=true`,
    [hashPassword(pw)],
  );
  // Mẫu trả lời nhanh và nhãn mẫu để thử ngay trên demo (chạy lại không tạo trùng)
  for (const [shortcut, body] of DEMO_QUICK_REPLIES) await query('INSERT INTO quick_replies (shortcut, body) VALUES ($1,$2) ON CONFLICT (shortcut) DO NOTHING', [shortcut, body]);
  for (const [name, tone] of DEMO_LABELS) await query('INSERT INTO labels (name, name_key, tone) VALUES ($1,$2,$3) ON CONFLICT (name_key) DO NOTHING', [name, name.toLocaleLowerCase('vi-VN'), tone]);
  const has = await one<{ n: number }>('SELECT count(*)::int AS n FROM conversations');
  if ((has?.n ?? 0) === 0) for (const s of SAMPLE) await queue(...s);
  // Bộ tin thêm chỉ gieo một lần (đánh dấu bằng khách f-401)
  const extra = await one('SELECT 1 FROM conversations WHERE customer_external_id = $1', ['f-401']);
  if (!extra) for (const s of EXTRA) await queue(...s);
  console.log(`Đã dựng dữ liệu demo: ${PAGES.length} gian, ${SAMPLE.length + (extra ? 0 : EXTRA.length)} tin giả`);
}

async function main(): Promise<void> {
  requireDemo();
  const [cmd, page, ...rest] = process.argv.slice(2);
  if (cmd === 'seed') await seed();
  else if (cmd === 'inject' && PAGES.some((p) => p.key === page) && rest.join(' ').trim()) {
    await queue(page as PageKey, `k-${Date.now().toString(36)}`, 'Khách demo', rest.join(' ').trim(), 0, 'customer');
    console.log('Đã thêm tin khách giả vào hàng chờ');
  } else {
    console.log('Dùng: seed | inject <shopee|tiktok|facebook|zalo> "<tin>"');
    process.exitCode = 1;
  }
}

main()
  .catch((e: unknown) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => void closeDb());
