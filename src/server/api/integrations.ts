// Cấu hình tích hợp nền tảng thứ ba ở Connect (chỉ Quản trị): xem, lưu, xoá từng nhóm; kèm các địa chỉ của botHub cần khai báo ở trang
// nhà cung cấp. Không bao giờ trả bí mật; nhật ký thao tác chỉ ghi tên ô đã đổi.
import { Hono } from 'hono';
import { z } from 'zod';
import {
  deleteIntegration,
  INTEGRATION_IDS,
  integrationEndpoints,
  IntegrationInputError,
  integrationView,
  saveIntegration,
  type IntegrationId,
} from '../../lib/integration-config.js';
import { audit } from '../audit.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { HttpError, parseBody } from '../util.js';

export const integrationRoutes = new Hono<AppEnv>();

function idOf(raw: string): IntegrationId {
  if (!(INTEGRATION_IDS as string[]).includes(raw)) throw new HttpError(404, 'Không có nhóm cấu hình này');
  return raw as IntegrationId;
}

integrationRoutes.get('/', requireAdmin, async (c) => {
  c.header('Cache-Control', 'no-store');
  const items = await Promise.all(INTEGRATION_IDS.map((id) => integrationView(id)));
  return c.json({ integrations: items, endpoints: integrationEndpoints() });
});

integrationRoutes.put('/:id', requireAdmin, async (c) => {
  const id = idOf(c.req.param('id'));
  const b = await parseBody(c, z.object({ values: z.record(z.string().max(80), z.string().max(600)) }).strict());
  let changed;
  try {
    changed = await saveIntegration(id, b.values, c.get('user').id);
  } catch (e) {
    if (e instanceof IntegrationInputError) throw new HttpError(400, e.message);
    throw e;
  }
  await audit(c.get('user').id, 'INTEGRATION_CONFIG_SAVE', 'setting', id, undefined, { fields: changed });
  c.header('Cache-Control', 'no-store');
  return c.json({ ok: true, integration: await integrationView(id) });
});

integrationRoutes.delete('/:id', requireAdmin, async (c) => {
  const id = idOf(c.req.param('id'));
  const had = await deleteIntegration(id);
  if (had) await audit(c.get('user').id, 'INTEGRATION_CONFIG_DELETE', 'setting', id);
  return c.json({ ok: true, integration: await integrationView(id) });
});
