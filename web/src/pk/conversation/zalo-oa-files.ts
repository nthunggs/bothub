// Zalo OA chỉ nhận ảnh jpg, png tối đa 1 MB và tệp PDF, DOC, DOCX, CSV tối đa 5 MB (tài liệu Zalo, đọc 06/12/2026).
// Ảnh nhân viên chọn thường lớn hơn hoặc là webp: trình duyệt tự thu nhỏ thành jpg vừa giới hạn trước khi tải lên, nhân viên không phải tự sửa ảnh.
// Tệp sai loại hoặc quá cỡ thì báo ngay, không để gửi rồi mới lỗi.

export const ZALO_OA_IMAGE_MAX_BYTES = 1024 * 1024;
export const ZALO_OA_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Chừa lề dưới giới hạn của Zalo */
const TARGET_BYTES = 950 * 1024;
const MAX_SIDE = 1920;
const FILE_EXT = ['pdf', 'doc', 'docx', 'csv'];

const extOf = (name: string): string => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');
const isImage = (f: File): boolean => f.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extOf(f.name));

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** Thu ảnh thành jpg không quá TARGET_BYTES của Zalo OA. */
export const shrinkImage = (file: File): Promise<File | null> => imageToJpeg(file, TARGET_BYTES, MAX_SIDE);

/** Đổi một ảnh thành jpg không quá `targetBytes`, cạnh dài tối đa `maxSide`: giảm chất lượng trước, vẫn lớn thì giảm kích thước. Không vừa nổi thì null. */
export async function imageToJpeg(file: File, targetBytes: number, maxSide: number): Promise<File | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  let scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  for (let round = 0; round < 6; round++) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // Nền trắng cho ảnh png, webp có vùng trong suốt (jpg không có trong suốt)
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const q of [0.86, 0.76, 0.66, 0.56]) {
      const blob = await toJpeg(canvas, q);
      if (blob && blob.size <= targetBytes) {
        const base = file.name.includes('.') ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name || 'anh';
        return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
      }
    }
    scale *= 0.75;
  }
  return null;
}

export type ZaloOaPrepared = { ok: true; file: File; shrunk: boolean } | { ok: false; error: string };

/** Chuẩn bị một ảnh hoặc tệp cho hội thoại Zalo OA. */
export async function prepareForZaloOa(file: File): Promise<ZaloOaPrepared> {
  if (isImage(file)) {
    const fits = (file.type === 'image/jpeg' || file.type === 'image/png') && file.size <= ZALO_OA_IMAGE_MAX_BYTES;
    if (fits) return { ok: true, file, shrunk: false };
    const small = await shrinkImage(file);
    return small ? { ok: true, file: small, shrunk: true } : { ok: false, error: `"${file.name}": không thu nhỏ được ảnh này xuống 1 MB cho Zalo, thử ảnh khác` };
  }
  if (!FILE_EXT.includes(extOf(file.name))) return { ok: false, error: `"${file.name}": Zalo OA chỉ nhận tệp PDF, DOC, DOCX, CSV` };
  if (file.size > ZALO_OA_FILE_MAX_BYTES) return { ok: false, error: `"${file.name}": Zalo OA chỉ nhận tệp tối đa 5 MB` };
  return { ok: true, file, shrunk: false };
}
