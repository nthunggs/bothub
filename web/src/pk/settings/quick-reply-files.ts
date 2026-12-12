// Ảnh, tệp gắn sẵn vào mẫu trả lời nhanh: tải lên, gỡ (Cài đặt) và lấy về thành File để khung soạn gửi kèm tin.
import { ApiError } from '../../api';

export interface QuickReplyFile {
  id: string;
  kind: 'image' | 'file';
  name: string;
  mime: string;
  size: number;
}

/** Số ảnh, tệp tối đa gắn vào một mẫu (khớp MAX_QUICK_REPLY_FILES ở máy chủ). */
export const MAX_QUICK_REPLY_FILES = 5;

async function fail(res: Response): Promise<never> {
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Không phải JSON
  }
  throw new ApiError(res.status, typeof data.error === 'string' ? data.error : 'Có lỗi, thử lại sau', {});
}

/** Gắn một ảnh hoặc tệp vào mẫu. */
export async function uploadQuickReplyFile(pageId: number, replyId: number, file: File): Promise<QuickReplyFile> {
  const form = new FormData();
  form.set('file', file, file.name);
  const res = await fetch(`/api/pk/settings/${pageId}/quick-replies/${replyId}/files`, { method: 'POST', headers: { 'X-Requested-With': 'fetch' }, body: form, credentials: 'same-origin' });
  if (!res.ok) return fail(res);
  return (await res.json()) as QuickReplyFile;
}

/** Lấy các tệp của mẫu về dạng File, giữ tên và loại, để đưa vào danh sách gửi kèm của tin. */
export async function fetchQuickReplyFiles(files: QuickReplyFile[]): Promise<File[]> {
  return Promise.all(files.map(async (f) => {
    const res = await fetch(`/api/inbox/quick-reply-files/${f.id}`, { headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' });
    if (!res.ok) return fail(res);
    return new File([await res.blob()], f.name, { type: f.mime });
  }));
}
