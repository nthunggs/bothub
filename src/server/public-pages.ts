// Trang công khai cho Meta App Review: chính sách quyền riêng tư (/privacy) và hướng dẫn xoá dữ liệu (/data-deletion).
// Mẫu HTML trong src/server/public-pages/ (ảnh Docker có chép src), đọc một lần rồi giữ trong bộ nhớ. Không cần đăng nhập.
// Mẫu không ghi tên công ty nào: tên pháp nhân, mã số thuế, địa chỉ, email, thương hiệu và tên app Meta lấy từ cấu hình
// "Đơn vị vận hành" (Connect, hoặc biến OPERATOR_*), ghép vào mỗi lần trả trang nên Quản trị sửa xong là trang đổi theo.
// Trang không có script: CSP chỉ cho style nội tuyến, không nạp gì từ ngoài, không cho nhúng khung.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import { env } from '../config.js';
import { integ } from '../lib/integration-config.js';

const DIR = path.resolve(process.cwd(), 'src/server/public-pages');
export const PUBLIC_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const cache = new Map<string, string>();
async function load(file: string): Promise<string> {
  let html = cache.get(file);
  if (html === undefined) {
    html = await readFile(path.join(DIR, file), 'utf8');
    cache.set(file, html);
  }
  return html;
}

/** Thông tin đơn vị vận hành, đúng như Quản trị nhập (chưa thoát ký tự HTML). */
export interface OperatorInfo {
  name: string;
  nameEn: string;
  shortName: string;
  taxCode: string;
  address: string;
  email: string;
  brands: string[];
  metaApps: string[];
  /** Địa chỉ gốc của bản cài (APP_ORIGIN) */
  origin: string;
}

const splitList = (v: string): string[] => v.split(',').map((x) => x.trim()).filter(Boolean);

export function operatorInfo(): OperatorInfo {
  const c = integ();
  return {
    name: c.OPERATOR_NAME.trim(),
    nameEn: c.OPERATOR_NAME_EN.trim(),
    shortName: c.OPERATOR_SHORT_NAME.trim(),
    taxCode: c.OPERATOR_TAX_CODE.trim(),
    address: c.OPERATOR_ADDRESS.trim(),
    email: c.OPERATOR_EMAIL.trim(),
    brands: splitList(c.OPERATOR_BRANDS),
    metaApps: splitList(c.OPERATOR_META_APPS),
    origin: env().APP_ORIGIN.replace(/\/+$/, ''),
  };
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** "A", "A và B", "A, B và C" */
const joinList = (items: string[], and: string): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`);
const quoted = (items: string[]): string[] => items.map((x) => `“${esc(x)}”`);

/** Các đoạn ghép vào mẫu. Giá trị đã thoát ký tự HTML; ô nào Quản trị để trống thì câu tương ứng tự rút gọn. */
export function operatorVars(o: OperatorInfo): Record<string, string> {
  const name = esc(o.name || 'đơn vị vận hành bản cài botHub này');
  const nameEn = esc(o.nameEn || o.name || 'the operator of this botHub installation');
  const apps = quoted(o.metaApps);
  const brands = o.brands.map(esc);
  const mail = esc(o.email);
  const mailHref = encodeURI(o.email);
  const introVi = [o.taxCode && `MST ${esc(o.taxCode)}`, o.shortName && `“${esc(o.shortName)}”`, '“chúng tôi”'].filter(Boolean).join(', ');
  const introEn = [o.nameEn && o.name && o.nameEn !== o.name && esc(o.name), o.taxCode && `tax code ${esc(o.taxCode)}`, o.shortName && `“${esc(o.shortName)}”`, '“we”'].filter(Boolean).join(', ');
  const appsVi = apps.length === 0 ? 'botHub kết nối với Meta qua ứng dụng Meta của chính chúng tôi.'
    : apps.length === 1 ? `botHub kết nối với Meta qua ứng dụng Meta của chính chúng tôi: ${apps[0]}.`
    : `botHub kết nối với Meta qua ${apps.length === 2 ? 'hai' : 'các'} ứng dụng Meta của chính chúng tôi: ${joinList(apps, 'và')}.`;
  const appsEn = apps.length === 0 ? 'botHub connects to Meta through a Meta app that we own.'
    : apps.length === 1 ? `botHub connects to Meta through a Meta app that we own: ${apps[0]}.`
    : `botHub connects to Meta through ${apps.length === 2 ? 'two ' : ''}Meta apps that we own: ${joinList(apps, 'and')}.`;
  const contact = [
    `<p>${name}${o.nameEn && o.name && o.nameEn !== o.name ? ` (${esc(o.nameEn)})` : ''}`,
    o.taxCode && `Mã số thuế / Tax code: ${esc(o.taxCode)}`,
    o.address && esc(o.address),
    o.email ? `Email: <a href="mailto:${mailHref}">${mail}</a>` : 'Email: (chưa cấu hình / not configured)',
  ].filter(Boolean).join('<br>\n  ');
  return {
    name,
    name_en: nameEn,
    short_en: esc(o.shortName || o.nameEn || o.name || 'its operator'),
    title_suffix: o.shortName ? ` (${esc(o.shortName)})` : '',
    intro_paren_vi: `(${introVi})`,
    intro_paren_en: `(${introEn})`,
    meta_apps_vi: appsVi,
    meta_apps_en: appsEn,
    brands_paren_vi: brands.length ? ` (thương hiệu ${joinList(brands, 'và')})` : '',
    brands_paren_en: brands.length ? ` (the ${joinList(brands, 'and')} brand${brands.length > 1 ? 's' : ''})` : '',
    dd_meta_vi: apps.length ? `, kết nối qua ${apps.length > 1 ? 'các ' : ''}ứng dụng Meta ${joinList(apps, 'và')}` : '',
    dd_meta_en: apps.length ? `, connected through the Meta app${apps.length > 1 ? 's' : ''} ${joinList(apps, 'and')}` : '',
    brands_owner_vi: brands.length ? `của ${joinList(brands, 'và')}` : 'của chúng tôi',
    brands_owner_en: brands.length ? `of ${joinList(brands, 'and')}` : 'that we own',
    email_link_subject: o.email ? `<a href="mailto:${mailHref}?subject=Data%20deletion%20request%20-%20botHub">${mail}</a>` : '(chưa cấu hình / not configured)',
    contact_block: `${contact}</p>`,
    origin: esc(o.origin),
    host: esc(o.origin.replace(/^https?:\/\//, '')),
  };
}

/** Thay các ô {{tên}} trong mẫu; ô lạ để nguyên cho dễ thấy khi mẫu viết sai. */
export function renderPublicPage(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (m, k: string) => vars[k] ?? m);
}

export const publicPageRoutes = new Hono();

for (const [route, file] of [['/privacy', 'privacy.html'], ['/data-deletion', 'data-deletion.html']] as const) {
  publicPageRoutes.get(route, async (c) => {
    const info = operatorInfo();
    const html = renderPublicPage(await load(file), operatorVars(info));
    // Chưa có tên đơn vị vận hành (chưa nhập, hoặc lúc khởi động chưa nạp được cấu hình): không cho lưu đệm bản thiếu thông tin
    c.header('Cache-Control', info.name ? 'public, max-age=3600' : 'no-store');
    c.header('Content-Security-Policy', PUBLIC_PAGE_CSP);
    return c.html(html);
  });
}
