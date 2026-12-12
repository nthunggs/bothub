// Ảnh đính kèm khi thử bot: thu nhỏ trong trình duyệt (cạnh dài tối đa 1024 điểm, JPEG) để thân yêu cầu API (tối đa 1 MB) luôn đủ chỗ.
export interface TryImage {
  media_type: 'image/jpeg';
  /** base64 không kèm tiền tố data: */
  data: string;
  /** Địa chỉ xem trước trong trình duyệt */
  preview: string;
}

const MAX_SIDE = 1024;
/** Khớp TRY_IMAGE_MAX_B64 ở máy chủ */
const MAX_B64 = 800_000;

export async function readTryImage(file: File): Promise<TryImage> {
  if (!file.type.startsWith('image/')) throw new Error('Chọn tệp ảnh (jpg, png, webp)');
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error('Không đọc được ảnh này, thử ảnh khác');
  let side = MAX_SIDE;
  for (let attempt = 0; attempt < 4; attempt++) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * k));
    canvas.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.82);
    const data = url.slice(url.indexOf(',') + 1);
    if (data.length <= MAX_B64) {
      bmp.close();
      return { media_type: 'image/jpeg', data, preview: url };
    }
    side = Math.round(side * 0.7);
  }
  bmp.close();
  throw new Error('Ảnh quá lớn, thử ảnh nhỏ hơn');
}
