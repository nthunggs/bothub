// npm run meta:fix-shared-cards [-- --apply] [--days=30]: bổ sung nội dung thẻ (thẻ sản phẩm, thẻ generic) cho tin Messenger/Instagram cũ đang hiện "[Mẫu tin có nút bấm]".
// Mặc định chỉ xem trước (đếm và hỏi thử Graph vài tin, không ghi gì). `--apply` ghi thật, chậm vừa phải để không chạm hạn mức Graph. Sao lưu DB trước khi `--apply`.
import { closeDb } from '../db/index.js';
import { runSharedCardsBackfill } from '../inbox/shared-cards-backfill.js';

try {
  const days = process.argv.find((a) => a.startsWith('--days='))?.slice('--days='.length);
  const r = await runSharedCardsBackfill({ apply: process.argv.includes('--apply'), ...(days ? { days: Number(days) } : {}) });
  console.log(JSON.stringify(r, null, 2));
} catch (e) {
  console.error(`Không chạy được: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
