// Chọn app Meta cho kênh WhatsApp theo META_WA_APP (legacy | new, mặc định legacy).
import { integ } from '../../lib/integration-config.js';
import { legacyMetaApp, newMetaApp, type MetaApp } from '../meta/apps.js';

/** App dùng để nối WhatsApp; chọn app mới mà chưa cấu hình đủ thì null (không lặng lẽ quay về app cũ). */
export function whatsappApp(): MetaApp | null {
  return integ().META_WA_APP === 'new' ? newMetaApp() : legacyMetaApp();
}
