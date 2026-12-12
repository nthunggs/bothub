// Dòng báo mờ trong khung chat (bot chuyển hội thoại cho nhân viên): xếp vào giữa các tin theo giờ.
export interface ConvNotice {
  id: number;
  kind: 'bot_handoff';
  note: string;
  /** ISO */
  at: string;
}

/**
 * Mỗi dòng báo nằm ngay sau tin cuối cùng có giờ không muộn hơn nó. Khoá của Map là chỉ số tin trong danh sách đang hiện; -1 = trước tin đầu tiên.
 * Còn tin cũ chưa tải (hasOlder) thì dòng báo cũ hơn tin đầu tiên được ẩn, tải thêm tin cũ sẽ hiện đúng chỗ.
 */
export function placeNotices(msgs: { at: string }[], notices: ConvNotice[], hasOlder: boolean): Map<number, ConvNotice[]> {
  const out = new Map<number, ConvNotice[]>();
  const times = msgs.map((m) => Date.parse(m.at));
  for (const n of [...notices].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id)) {
    const t = Date.parse(n.at);
    let idx = -1;
    for (let i = times.length - 1; i >= 0; i--) {
      if (times[i]! <= t) {
        idx = i;
        break;
      }
    }
    if (idx === -1 && hasOlder) continue;
    out.set(idx, [...(out.get(idx) ?? []), n]);
  }
  return out;
}

/** Chữ của dòng báo. Lý do không chấm cuối; lý do cũ mở đầu bằng "AI" (ghi trước khi đổi cách gọi) cũng hiện là "Bot AI". */
export const noticeText = (n: ConvNotice): string =>
  `Bot AI chưa trả lời được, đã chuyển cho nhân viên. Lý do: ${n.note.replace(/[.\s]+$/, '').replace(/^AI /, 'Bot AI ')}`;
