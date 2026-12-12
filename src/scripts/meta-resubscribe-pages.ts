// npm run meta:resubscribe-pages: đăng ký lại webhook cho mọi page Facebook đã nối (chạy một lần trong container).
import { closeDb } from '../db/index.js';
import { PAGE_WEBHOOK_FIELDS } from '../channels/meta/graph.js';
import { resubscribePages } from '../channels/meta/resubscribe.js';

try {
  const r = await resubscribePages();
  console.log(`Đã đăng ký lại ${r.ok} page với field: ${PAGE_WEBHOOK_FIELDS.join(', ')}`);
  for (const f of r.failed) console.error(`Lỗi page "${f.name}": ${f.error}`);
  process.exitCode = r.failed.length ? 1 : 0;
} catch (e) {
  console.error(`Không chạy được: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
