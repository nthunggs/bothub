// WhatsApp quét mã: ảnh nhân viên gửi chỉ nằm tạm trên máy chủ botHub tới khi gửi xong. Ngay sau đó tin chuyển sang xem bằng ảnh của WhatsApp
// (mã ảnh ở cầu nối, tải và giải mã lúc xem) và tệp trên máy chủ bị xoá. Tệp không phải ảnh, và ảnh cầu nối không trả mã, vẫn giữ như cũ.
import { withTx } from '../db/index.js';
import { removeStored, type OutgoingFile } from './attachments.js';

interface Element {
  type?: string;
  file_id?: string;
  [k: string]: unknown;
}

/**
 * `mediaIds` cùng thứ tự với `stored`. Trả số ảnh đã chuyển. Tin vừa bị sửa (phần tử không còn đúng mã tệp) thì bỏ qua phần tử đó.
 * Chỉ xoá tệp trên đĩa sau khi giao dịch đã ghi xong; lỗi xoá không ảnh hưởng tin.
 */
export async function adoptSentMedia(messageId: number, stored: OutgoingFile[], mediaIds: (string | null)[], remove: (files: OutgoingFile[]) => Promise<void> = removeStored): Promise<number> {
  const picks = stored.flatMap((f, i) => (f.kind === 'image' && mediaIds[i] ? [{ f, i, mediaId: mediaIds[i]! }] : []));
  if (!picks.length) return 0;
  const done = await withTx(async (client) => {
    const cur = await client.query<{ attachments: Element[] | null }>('SELECT attachments FROM messages WHERE id=$1 FOR UPDATE', [messageId]);
    const atts = cur.rows[0]?.attachments;
    if (!Array.isArray(atts)) return [];
    const next = atts.map((e) => ({ ...e }));
    const adopted: typeof picks = [];
    for (const p of picks) {
      const el = next[p.i];
      if (!el || el.file_id !== p.f.id || el.type !== 'image') continue;
      delete el.file_id;
      el.mediaId = p.mediaId;
      adopted.push(p);
    }
    if (!adopted.length) return [];
    await client.query('UPDATE messages SET attachments=$2::jsonb WHERE id=$1', [messageId, JSON.stringify(next)]);
    await client.query('DELETE FROM outgoing_attachments WHERE id = ANY($1::uuid[])', [adopted.map((p) => p.f.id)]);
    return adopted;
  });
  await remove(done.map((p) => p.f)).catch(() => undefined);
  return done.length;
}
