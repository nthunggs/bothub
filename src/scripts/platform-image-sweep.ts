// npm run images:platform-sweep [-- --apply]: đổi ảnh và tệp nhân viên đã gửi sang địa chỉ của nền tảng rồi xoá tệp trên máy chủ (cùng việc chạy lúc 00:00 giờ Việt Nam).
// Mặc định chỉ xem trước (không sửa DB, không xoá tệp), in số liệu theo nguồn (kèm riêng số tệp không phải ảnh) và lý do giữ lại. `--apply` đổi thật, chỉ với nguồn trong PLATFORM_IMAGE_SOURCES.
import { closeDb } from '../db/index.js';
import { runPlatformImageSweep } from '../inbox/platform-image-sweep.js';

try {
  const apply = process.argv.includes('--apply');
  const r = await runPlatformImageSweep({ dryRun: !apply });
  console.log(JSON.stringify(r, null, 2));
} catch (e) {
  console.error(`Không chạy được: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
