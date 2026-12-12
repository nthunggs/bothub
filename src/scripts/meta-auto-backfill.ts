// npm run meta:fix-auto [-- --apply] [--since=<ISO>]: gắn cờ tin tự động của Meta bị bỏ sót (lời chào của Page) và tính lại trạng thái hội thoại.
// Mặc định chỉ xem trước (chạy trong giao dịch rồi huỷ), in số liệu theo ngày giờ Việt Nam. `--apply` ghi thật. Mốc mặc định: 00:00 ngày 09/12/2026.
import { closeDb } from '../db/index.js';
import { runMetaAutoBackfill } from '../inbox/meta-auto-backfill.js';

try {
  const since = process.argv.find((a) => a.startsWith('--since='))?.slice('--since='.length);
  const r = await runMetaAutoBackfill({ apply: process.argv.includes('--apply'), ...(since ? { since } : {}) });
  console.log(JSON.stringify(r, null, 2));
} catch (e) {
  console.error(`Không chạy được: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
