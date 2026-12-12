// Link nguồn Up AOV của một bot: nhận cả link Lark Base lẫn link Google Sheets, tự nhận loại theo địa chỉ.
// Chỉ lấy mã từ đường dẫn; máy chủ không bao giờ gọi tới địa chỉ người dùng dán.
import { parseBaseLink } from './base-link.js';
import { parseSheetLink } from './google-sheet.js';

export type SourceKind = 'lark_base' | 'google_sheets';

export interface SourceLink {
  kind: SourceKind;
  /** Mã Base (Lark) hoặc mã bảng tính (Google) */
  sourceId: string;
  /** Link đã chuẩn hoá để hiện lại */
  url: string;
}

export const SOURCE_LINK_HINT = 'Dán link Lark Base (…larksuite.com/base/…) hoặc link Google Sheets (docs.google.com/spreadsheets/d/…)';

export function parseSourceLink(raw: string): { ok: true; link: SourceLink } | { ok: false; error: string } {
  let host = '';
  try {
    host = new URL(raw.trim()).hostname;
  } catch {
    return { ok: false, error: `Link chưa đúng. ${SOURCE_LINK_HINT}` };
  }
  if (host === 'docs.google.com') {
    const p = parseSheetLink(raw);
    return p.ok ? { ok: true, link: { kind: 'google_sheets', sourceId: p.link.spreadsheetId, url: p.link.url } } : p;
  }
  const b = parseBaseLink(raw);
  if (b.ok) return { ok: true, link: { kind: 'lark_base', sourceId: b.link.appToken, url: b.link.url } };
  const looksLark = ['larksuite.com', 'larkoffice.com', 'feishu.cn'].some((h) => host === h || host.endsWith(`.${h}`));
  return looksLark ? b : { ok: false, error: `Link này không nhận được. ${SOURCE_LINK_HINT}` };
}
