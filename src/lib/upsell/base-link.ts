// Đọc link Lark Base dán ở Cài đặt. Chỉ lấy mã Base từ đường dẫn, không bao giờ gọi tới địa chỉ trong link (máy chủ chỉ gọi API cố định của Lark).
const HOSTS = ['larksuite.com', 'larkoffice.com', 'feishu.cn'];
const TOKEN_RE = /^[A-Za-z0-9]{10,40}$/;

export interface BaseLink {
  appToken: string;
  /** Link đã chuẩn hoá (không kèm tham số) để hiện lại ở Cài đặt */
  url: string;
}

export function parseBaseLink(raw: string): { ok: true; link: BaseLink } | { ok: false; error: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'Link chưa đúng. Dán link của Lark Base, dạng https://…larksuite.com/base/…' };
  }
  if (u.protocol !== 'https:' || !HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    return { ok: false, error: 'Đây không phải link Lark. Dán link của Lark Base, dạng https://…larksuite.com/base/…' };
  }
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] === 'wiki') return { ok: false, error: 'Link này nằm trong Wiki. Mở Base rồi dán link có dạng …/base/… (không phải …/wiki/…)' };
  const at = parts.indexOf('base');
  const token = at >= 0 ? parts[at + 1] : undefined;
  if (!token || !TOKEN_RE.test(token)) return { ok: false, error: 'Không thấy mã Base trong link. Dán link của Lark Base, dạng https://…larksuite.com/base/…' };
  return { ok: true, link: { appToken: token, url: `https://${u.hostname}/base/${token}` } };
}
