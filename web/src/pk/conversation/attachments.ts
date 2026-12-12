// Ảnh, tệp gửi kèm trong ô soạn: kiểm sơ bộ ở trình duyệt (máy chủ vẫn kiểm lại theo nội dung) và gửi multipart.
import { ApiError } from '../../api';

export const MAX_FILES = 10;
export const MAX_IMAGE_MB = 8;
export const MAX_FILE_MB = 25;
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
const FILE_EXT = ['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'csv'];

export const IMAGE_ACCEPT = '.jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif';
export const FILE_ACCEPT = FILE_EXT.map((e) => `.${e}`).join(',');

export interface PendingFile {
  key: string;
  file: File;
  isImage: boolean;
  /** Địa chỉ xem trước của ảnh (blob), thu hồi khi bỏ */
  preview: string | null;
}

const extOf = (name: string): string => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/** Ảnh dán từ clipboard thường tên "image.png" hoặc trống; tên trống thì đặt tên theo loại. */
function named(f: File): File {
  if (f.name) return f;
  const ext = f.type === 'image/jpeg' ? 'jpg' : (f.type.split('/')[1] ?? 'png');
  return new File([f], `anh-dan.${ext}`, { type: f.type });
}

export function toPending(raw: File): { ok: true; item: PendingFile } | { ok: false; error: string } {
  const file = named(raw);
  const ext = extOf(file.name);
  const isImage = IMAGE_EXT.includes(ext);
  if (!isImage && !FILE_EXT.includes(ext)) return { ok: false, error: `"${file.name}": loại này chưa gửi được (ảnh jpg, png, webp, gif; tệp pdf, docx, xlsx, pptx, txt, csv)` };
  const limit = (isImage ? MAX_IMAGE_MB : MAX_FILE_MB) * 1024 * 1024;
  if (file.size === 0) return { ok: false, error: `"${file.name}" rỗng` };
  if (file.size > limit) return { ok: false, error: `"${file.name}" quá ${isImage ? MAX_IMAGE_MB : MAX_FILE_MB} MB` };
  return { ok: true, item: { key: crypto.randomUUID(), file, isImage, preview: isImage ? URL.createObjectURL(file) : null } };
}

export const releasePending = (items: PendingFile[]): void => items.forEach((i) => i.preview && URL.revokeObjectURL(i.preview));

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Gửi chữ kèm ảnh, tệp (multipart). Lỗi trả về dạng ApiError như api() để chỗ gọi xử lý giống tin chữ. */
/** Trả về chữ máy chủ đã gửi thật (có thể khác chữ gõ: tự sửa câu chữ, chữ ký); máy chủ cũ không trả thì null. */
export async function sendWithFiles(convId: number, body: { text: string; approve: boolean; clientKey: string; files: File[]; isTemplate?: boolean }): Promise<string | null> {
  const form = new FormData();
  form.set('text', body.text);
  form.set('approve_draft', String(body.approve));
  form.set('client_key', body.clientKey);
  if (body.isTemplate) form.set('is_template', 'true');
  for (const f of body.files) form.append('files', f, f.name);
  const res = await fetch(`/api/inbox/conversations/${convId}/reply-files`, { method: 'POST', headers: { 'X-Requested-With': 'fetch' }, body: form, credentials: 'same-origin' });
  if (res.ok) {
    const sent = (await res.json().catch(() => null)) as { text?: unknown } | null;
    return typeof sent?.text === 'string' ? sent.text : null;
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Không phải JSON
  }
  const { error, ...extra } = data;
  throw new ApiError(res.status, res.status === 401 ? 'Hết phiên đăng nhập, tải lại trang rồi gửi lại' : typeof error === 'string' ? error : 'Có lỗi, thử lại sau', extra);
}
