// Hàm nhỏ dùng chung: định dạng số, giờ, nền tảng, so sánh từ.
import type { Mode } from './types';

const nf = new Intl.NumberFormat('vi-VN');
export const fmtNum = (n: number): string => nf.format(n);
export const fmtVnd = (n: number): string => `${nf.format(Math.round(n))} đ`;

export function timeAgo(iso: string | null): string {
  if (!iso) return 'chưa có tin';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'vừa xong';
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return `${Math.floor(s / 86400)} ngày trước`;
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}

export const PLATFORM_LABEL: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok Social',
  tiktok_shop: 'TikTok Seller',
  zalo_oa: 'Zalo OA',
  threads: 'Threads',
  whatsapp: 'WhatsApp',
  whatsapp_qr: 'WhatsApp QR',
  zalo_personal: 'Zalo cá nhân',
  google: 'Google',
  other: 'Khác',
};
export const platformLabel = (p: string): string => PLATFORM_LABEL[p] ?? p;

/** Tính năng nào bị khoá theo nền tảng; chuỗi = lý do. */
export interface Caps {
  inbox: string | null;
  comment: string | null;
  privateReply: string | null;
}
export function capsOf(platform: string): Caps {
  switch (platform) {
    case 'facebook':
    case 'instagram':
      return { inbox: null, comment: null, privateReply: null };
    case 'threads':
      return { inbox: 'Threads chưa có cách nhắn riêng/inbox', comment: null, privateReply: 'Nền tảng này chưa hỗ trợ nhắn riêng' };
    case 'tiktok':
      return { inbox: null, comment: null, privateReply: 'Chỉ trả lời công khai dưới comment' };
    case 'zalo_oa':
      return { inbox: null, comment: 'Zalo OA không có comment', privateReply: 'Chỉ nhắn trong hộp thư' };
    case 'google':
      return { inbox: 'Google chỉ có đánh giá, không có tin nhắn', comment: 'Bot không trả lời đánh giá; AI soạn, tự trả lời đặt ở Cài đặt, mục "Xử lý đánh giá Google"', privateReply: 'Google không có nhắn riêng' };
    case 'shopee':
    case 'tiktok_shop':
      return { inbox: null, comment: 'Sàn chỉ có tin nhắn, không có comment', privateReply: 'Sàn không có nhắn riêng theo comment' };
    case 'whatsapp':
    case 'whatsapp_qr':
    case 'zalo_personal':
      return { inbox: null, comment: 'Kênh này chỉ có tin nhắn, không có comment', privateReply: 'Kênh này không có nhắn riêng theo comment' };
    default:
      return { inbox: null, comment: null, privateReply: 'Nền tảng này chưa hỗ trợ nhắn riêng' };
  }
}

export const MODE_LABEL: Record<Mode, string> = { off: 'Tắt', draft: 'Nháp', auto: 'Tự gửi' };

export const OUTCOME_LABEL: Record<string, string> = {
  drafted: 'Nháp',
  sent: 'Đã gửi',
  handoff: 'Chuyển người',
  blocked: 'Bị chặn',
  skipped: 'Bỏ qua',
  error: 'Lỗi',
};

export const SOURCE_LABEL: Record<string, string> = { inbox: 'Inbox', comment: 'Comment', private_reply: 'Nhắn riêng' };

export interface DiffPart {
  type: 'same' | 'del' | 'add';
  text: string;
}

/** So sánh theo từ (LCS). Văn bản quá dài thì coi như thay toàn bộ. */
export function wordDiff(a: string, b: string): DiffPart[] {
  const x = a.split(/(\s+)/).filter(Boolean);
  const y = b.split(/(\s+)/).filter(Boolean);
  if (x.length * y.length > 250_000) return [{ type: 'del', text: a }, { type: 'add', text: b }];
  const dp: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffPart[] = [];
  const push = (type: DiffPart['type'], text: string): void => {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  };
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      push('same', x[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push('del', x[i++]!);
    else push('add', y[j++]!);
  }
  while (i < x.length) push('del', x[i++]!);
  while (j < y.length) push('add', y[j++]!);
  return out;
}
