// Logo gian và ảnh đại diện Lark: kiểm ảnh theo nội dung, đọc thân có giới hạn, lưu tệp logo trong thư mục uploads.
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sniffFile, storedFullPath } from '../inbox/attachments.js';

export const MAX_AVATAR_BYTES = 1024 * 1024;
export const LOCAL_PREFIX = 'local:';

export interface AvatarImage {
  mime: string;
  ext: string;
}

/** Chỉ png, jpg, webp (nhận dạng theo byte đầu, không tin đuôi tên hay Content-Type); GIF và SVG bị loại. */
export function sniffAvatar(data: Buffer, maxBytes = MAX_AVATAR_BYTES): { ok: true; image: AvatarImage } | { ok: false; error: string } {
  if (data.length === 0) return { ok: false, error: 'Ảnh rỗng' };
  if (data.length > maxBytes) return { ok: false, error: `Ảnh quá ${maxBytes >= 1024 * 1024 ? `${maxBytes / 1024 / 1024} MB` : `${Math.round(maxBytes / 1024)} KB`}` };
  for (const ext of ['png', 'jpg', 'webp']) {
    const r = sniffFile(data, `a.${ext}`);
    if (r.ok && r.kind === 'image') return { ok: true, image: { mime: r.mime, ext: r.ext } };
  }
  return { ok: false, error: 'Chỉ nhận ảnh png, jpg hoặc webp' };
}

/** Đọc hết thân phản hồi/yêu cầu nhưng dừng ngay khi vượt `max` byte; null nếu vượt. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Buffer | null> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** SQL trả địa chỉ nội bộ của logo (kèm mốc thời gian để trình duyệt lấy lại khi đổi logo), null khi chưa có. Không bao giờ trả địa chỉ gốc. */
export const avatarUrlSql = (alias: string): string =>
  `CASE WHEN ${alias}.avatar_url IS NOT NULL THEN '/api/pages/' || ${alias}.id || '/avatar?v=' || COALESCE(extract(epoch FROM ${alias}.avatar_updated_at)::bigint, 0) END AS avatar_url`;

export async function storeLocalAvatar(pageId: number, data: Buffer, image: AvatarImage): Promise<string> {
  const rel = path.join('avatars', `${pageId}-${randomUUID()}.${image.ext}`);
  const full = storedFullPath(rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data, { flag: 'wx', mode: 0o640 });
  return `${LOCAL_PREFIX}${rel}`;
}

/** Xoá tệp logo cũ nếu là tệp trên đĩa. Lỗi thì bỏ qua (tệp mồ côi nhỏ không đáng làm hỏng thao tác). */
export async function removeLocalAvatar(stored: string | null): Promise<void> {
  if (!stored?.startsWith(LOCAL_PREFIX)) return;
  await rm(storedFullPath(stored.slice(LOCAL_PREFIX.length)), { force: true }).catch(() => undefined);
}
