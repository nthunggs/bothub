// Hai app Meta có thể chạy song song: app chính (META_APP_ID, mặc định, giữ cả WhatsApp) và app thứ hai tuỳ chọn (META_APP2_ID).
// Cấu hình nhập ở Connect hoặc biến môi trường (integ()). Page token gắn với app đã cấp nó, nên DB ghi app của từng dòng token
// và từng gian ở cột meta_app_id: null = app chính. Không bao giờ log secret.
import { integ } from '../../lib/integration-config.js';

export interface MetaApp {
  id: string;
  secret: string;
  legacy: boolean;
}

export function legacyMetaApp(): MetaApp | null {
  const { META_APP_ID: id, META_APP_SECRET: secret } = integ();
  return id && secret ? { id, secret, legacy: true } : null;
}

/** App mới chỉ bật khi có đủ id và secret, và id khác app cũ. */
export function newMetaApp(): MetaApp | null {
  const { META_APP_ID, META_APP2_ID: id, META_APP2_SECRET: secret } = integ();
  return id && secret && id !== META_APP_ID ? { id, secret, legacy: false } : null;
}

export function metaApps(): MetaApp[] {
  return [legacyMetaApp(), newMetaApp()].filter((a): a is MetaApp => a !== null);
}

/** Giá trị cột meta_app_id của dòng token/gian thuộc app này (null = app cũ). */
export const metaAppColumn = (app: MetaApp): string | null => (app.legacy ? null : app.id);

/** App ứng với cột meta_app_id (null = app cũ); app đó không còn cấu hình thì null. */
export function metaAppOf(column: string | null | undefined): MetaApp | null {
  if (!column) return legacyMetaApp();
  return metaApps().find((a) => a.id === column) ?? null;
}

/** Secret dùng kiểm chữ ký webhook: chữ ký đúng với secret của một trong hai app là nhận. */
export function webhookSecrets(): string[] {
  return [integ().META_APP_SECRET, newMetaApp()?.secret ?? ''].filter((s) => s.length > 0);
}

/** app_id của tin dội về do chính botHub gửi (qua app nào cũng là của mình). */
export function ownMetaAppIds(): string[] {
  return [integ().META_APP_ID, newMetaApp()?.id ?? ''].filter((s) => s.length > 0);
}
