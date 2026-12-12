// Luật theo nền tảng. "allowed" nói về việc TỰ GỬI; chế độ nháp vẫn được phép trừ khi hardBlock.
import type { Platform, Source } from '../shared/types.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface PlatformInput {
  platform: Platform;
  source: Source;
  /** Giờ tin gần nhất của khách (inbox) hoặc giờ của comment (comment/private_reply) */
  lastCustomerAt: Date | null;
  now: Date;
  /** Số tin bot đã gửi trong hội thoại này (cho TikTok) */
  botMessagesInConv: number;
  /** Comment này đã được nhắn riêng rồi */
  privateReplyAlreadySent: boolean;
}

export interface PlatformResult {
  allowed: boolean;
  note: string;
  /** Chặn cả nháp (nền tảng không có kênh này) */
  hardBlock: boolean;
}

function remaining(limitMs: number, ageMs: number): string {
  const left = Math.max(0, limitMs - ageMs);
  return `${Math.floor(left / HOUR)} giờ ${Math.floor((left % HOUR) / 60_000)} phút`;
}

export function checkPlatformRules(i: PlatformInput): PlatformResult {
  const ok = (note = ''): PlatformResult => ({ allowed: true, note, hardBlock: false });
  const noAuto = (note: string): PlatformResult => ({ allowed: false, note, hardBlock: false });
  const block = (note: string): PlatformResult => ({ allowed: false, note, hardBlock: true });
  const age = i.lastCustomerAt ? i.now.getTime() - i.lastCustomerAt.getTime() : null;

  // Zalo cá nhân: bot không soạn nháp, không tự gửi (nhân viên trả lời qua zalo-agent; luật này chỉ chặn bot)
  if (i.platform === 'zalo_personal') return block('Zalo cá nhân không hỗ trợ');

  if (i.source === 'private_reply') {
    if (i.platform !== 'facebook' && i.platform !== 'instagram') return block('nền tảng này không hỗ trợ nhắn riêng theo comment');
    if (i.privateReplyAlreadySent) return block('comment này đã nhắn riêng một lần');
    if (age !== null && age > 7 * DAY) return noAuto('quá 7 ngày kể từ comment, không nhắn riêng được');
    return ok(age !== null ? `còn ${remaining(7 * DAY, age)} để nhắn riêng` : '');
  }

  // Nền tảng chưa xác định: không có luật cửa sổ để dựa vào nên không tự gửi, chỉ soạn nháp
  if (i.platform === 'other') return noAuto('nền tảng chưa xác định, chỉ soạn nháp');

  if (i.source === 'comment') return ok();

  // inbox
  switch (i.platform) {
    case 'facebook':
    case 'instagram':
    case 'whatsapp':
      if (age === null) return ok();
      return age > DAY ? noAuto('ngoài cửa sổ 24 giờ') : ok(`còn ${remaining(DAY, age)} trong cửa sổ 24 giờ`);
    case 'tiktok':
      if (i.botMessagesInConv >= 10) return noAuto('bot đã gửi đủ 10 tin trong hội thoại TikTok');
      if (age !== null && age > 2 * DAY) return noAuto('ngoài cửa sổ 48 giờ của TikTok');
      return ok(age !== null ? `còn ${remaining(2 * DAY, age)} trong cửa sổ 48 giờ` : '');
    case 'zalo_oa':
      return age !== null && age > 2 * DAY ? noAuto('ngoài 48 giờ tốn phí') : ok();
    case 'threads':
      return block('Threads không có inbox, chỉ trả lời comment');
    default:
      return ok();
  }
}
