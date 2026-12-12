// Tải lại ảnh, tệp nhân viên đã gửi: cho người trong gian (404 với người ngoài gian), và địa chỉ ký ngắn hạn cho app sàn tải khi nhận lệnh gửi.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { one } from '../../db/index.js';
import { FILE_ID_RE, storedFullPath, verifyFileSig } from '../../inbox/attachments.js';
import { hasRole, roleForPage } from '../access.js';
import type { AppEnv } from '../auth-middleware.js';
import { HttpError } from '../util.js';

interface StoredRow {
  kind: 'image' | 'file';
  file_name: string;
  mime: string;
  size_bytes: number;
  storage_path: string;
}
interface FileRow extends StoredRow {
  code: string | null;
}

const NOT_FOUND = 'Không thấy tệp';

async function findFile(id: string): Promise<FileRow | null> {
  if (!FILE_ID_RE.test(id)) return null;
  return one<FileRow>(
    `SELECT a.kind, a.file_name, a.mime, a.size_bytes, a.storage_path, p.code
     FROM outgoing_attachments a JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id JOIN pages p ON p.id = c.page_id
     WHERE a.id = $1`,
    [id],
  );
}

async function serve(row: StoredRow, cache: string): Promise<Response> {
  let full: string;
  try {
    full = storedFullPath(row.storage_path);
    await stat(full);
  } catch {
    throw new HttpError(404, NOT_FOUND);
  }
  const ascii = row.file_name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new Response(Readable.toWeb(createReadStream(full)) as ReadableStream, {
    headers: {
      'Content-Type': row.mime,
      'Content-Length': String(row.size_bytes),
      // Ảnh xem tại chỗ; tệp luôn tải xuống, không mở trong trang
      'Content-Disposition': row.kind === 'image' ? 'inline' : `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
      'Cache-Control': cache,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

/** Gắn dưới /api/inbox: có phiên, có quyền với gian của hội thoại. */
export const outgoingFileRoutes = new Hono<AppEnv>();

/** Ảnh, tệp gắn sẵn vào mẫu trả lời nhanh: ai vào được hộp thư thì tải được (mẫu dùng chung mọi gian), để khung soạn đưa vào tin gửi kèm. */
outgoingFileRoutes.get('/quick-reply-files/:id', async (c) => {
  const id = c.req.param('id');
  if (!hasRole(c.get('user'), 'agent') || !FILE_ID_RE.test(id)) throw new HttpError(404, NOT_FOUND);
  const row = await one<StoredRow>('SELECT kind, file_name, mime, size_bytes, storage_path FROM quick_reply_files WHERE id=$1', [id]);
  if (!row) throw new HttpError(404, NOT_FOUND);
  return serve(row, 'private, max-age=300');
});
outgoingFileRoutes.get('/files/:id', async (c) => {
  const row = await findFile(c.req.param('id'));
  if (!row || roleForPage(c.get('user'), row.code) === null) throw new HttpError(404, NOT_FOUND);
  return serve(row, 'private, max-age=3600');
});

/** Gắn ở /files, không cần phiên: chỉ nhận địa chỉ có chữ ký còn hạn do bot ký cho app sàn. */
export const signedFileRoutes = new Hono();
signedFileRoutes.get('/out/:id', async (c) => {
  const id = c.req.param('id');
  if (!verifyFileSig(id, c.req.query('exp'), c.req.query('sig'))) return c.json({ error: NOT_FOUND }, 404);
  // Ảnh Auto inbox: Meta tải về qua địa chỉ ký này khi gửi tin nhắn riêng kèm ảnh
  const row = (await findFile(id)) ?? (await one<StoredRow>('SELECT \'image\'::text AS kind, file_name, mime, size_bytes, storage_path FROM auto_inbox_files WHERE id=$1', [id]));
  if (!row) return c.json({ error: NOT_FOUND }, 404);
  try {
    return await serve(row, 'no-store');
  } catch {
    return c.json({ error: NOT_FOUND }, 404);
  }
});
