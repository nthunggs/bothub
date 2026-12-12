// Người dùng trang quản trị (chỉ Quản trị). Người dùng thường do hub cấp; ở đây chỉ còn tài khoản cứu hộ (mật khẩu). Mật khẩu tạm chỉ hiện đúng một lần.
import { Hono } from 'hono';
import { z } from 'zod';
import { one, query, withTx } from '../../db/index.js';
import { hashPassword, randomToken } from '../../lib/crypto.js';
import { SapoError, sapoErrorText } from '../../lib/sapo/client.js';
import { audit } from '../audit.js';
import { requireAdmin, type AppEnv } from '../auth-middleware.js';
import { matchStaff, type LinkOutcome } from '../sapo-auto-link.js';
import { staffSapoClient, syncStaffSapoRights } from '../sapo-order-access.js';
import { buildUpdate, HttpError, idParam, parseBody } from '../util.js';

export const userRoutes = new Hono<AppEnv>();
userRoutes.use('*', requireAdmin);

const COLS = `id, username, display_name, role, lark_email, (lark_open_id IS NOT NULL) AS lark_bound, (hub_user_id IS NOT NULL) AS hub_bound, allow_password, (password_hash IS NOT NULL) AS has_password, active, locked_until, last_login_at, created_at,
  sapo_user_id::text AS sapo_user_id, sapo_user_name, sapo_can_create_orders, sapo_can_discount, sapo_synced_at,
  COALESCE((SELECT array_agg(l.location_id::text ORDER BY l.location_id) FROM user_sapo_locations l WHERE l.user_id = users.id), '{}') AS location_ids,
  sapo_default_location_id::text AS default_location_id`;

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, 'Tên đăng nhập 3–40 ký tự: chữ không dấu, số, dấu . _ -')
  // Tiền tố dành cho tài khoản tạo từ hub, tránh trùng tên
  .refine((u) => !u.startsWith('hub-'), 'Tên đăng nhập không được bắt đầu bằng "hub-" (dành cho tài khoản từ hub)');
const password = z.string().min(10, 'Mật khẩu tối thiểu 10 ký tự').max(200);
const email = z.string().trim().toLowerCase().email().max(200);

userRoutes.get('/', async (c) => c.json({ users: await query(`SELECT ${COLS} FROM users ORDER BY id`) }));

// ---- Tài khoản Sapo và kho được tạo đơn của từng người (khoá API Sapo là một khoá chung, quyền theo người và theo kho do botHub giữ) ----
/** fetch dùng đọc tài khoản và kho Sapo (test thay bản giả) */
export const sapoStaffFetch: { fn: typeof fetch } = { fn: (...a) => fetch(...a) };

/** Tài khoản và kho Sapo trực tiếp từ Sapo, qua cấu hình Sapo của bot đầu tiên có nguồn giá Sapo. */
async function liveSapoLists() {
  const sapo = await staffSapoClient(sapoStaffFetch.fn);
  if (!sapo) throw new HttpError(400, 'Chưa có bot nào nối Sapo (Cài đặt bot → Bot và nguồn giá)');
  try {
    const [users, locations] = await Promise.all([sapo.listUsers(), sapo.listLocations()]);
    return { users, locations };
  } catch (e) {
    throw new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không đọc được tài khoản Sapo');
  }
}

/** Danh sách để chọn trong hộp sửa. Mở màn Nhân viên cũng đồng bộ quyền của những người đã gắn (cùng một lệnh users.json). */
userRoutes.get('/sapo-accounts', async (c) => {
  const { users, locations } = await liveSapoLists();
  await syncStaffSapoRights(users);
  c.header('Cache-Control', 'private, no-store');
  // Email và chủ cửa hàng chỉ dùng khớp người ở máy chủ, không gửi ra trình duyệt
  return c.json({ users: users.map(({ id, name, active, can_create_orders, can_discount }) => ({ id, name, active, can_create_orders, can_discount })), locations });
});

/**
 * "Đồng bộ Sapo": một lượt đọc tài khoản Sapo, tự gắn người đang hoạt động chưa có liên kết khi khớp email hoặc tên và khớp duy nhất ở cả hai phía
 * (xem sapo-auto-link.ts), rồi làm mới quyền của mọi người đã gắn. Không đổi liên kết có sẵn; kho vẫn do Quản trị tick.
 */
userRoutes.post('/sapo-sync', async (c) => {
  const sapo = await staffSapoClient(sapoStaffFetch.fn);
  if (!sapo) throw new HttpError(400, 'Chưa có bot nào nối Sapo (Cài đặt bot → Bot và nguồn giá)');
  let sapoUsers;
  try {
    sapoUsers = await sapo.listUsers();
  } catch (e) {
    throw new HttpError(502, e instanceof SapoError ? sapoErrorText(e, false) : 'Không đọc được tài khoản Sapo');
  }
  if (sapoUsers.length === 0) throw new HttpError(502, 'Sapo trả danh sách tài khoản rỗng, chưa đồng bộ');
  const people = await query<{ id: number; display_name: string; lark_name: string | null; lark_email: string | null; sapo_user_id: string | null }>(
    'SELECT id, display_name, lark_name, lark_email, sapo_user_id::text AS sapo_user_id FROM users WHERE active ORDER BY id',
  );
  const me = c.get('user').id;
  const results: LinkOutcome[] = [];
  for (const o of matchStaff(people.map((p) => ({ ...p, id: Number(p.id) })), sapoUsers)) {
    if (o.status !== 'linked' || !o.sapo) {
      results.push(o);
      continue;
    }
    const su = sapoUsers.find((x) => x.id === o.sapo!.id)!;
    try {
      // Chỉ gắn khi người đó vẫn chưa có liên kết (hai lượt đồng bộ cùng lúc không đè nhau)
      const done = await one(
        'UPDATE users SET sapo_user_id=$2, sapo_user_name=$3, sapo_can_create_orders=$4, sapo_can_discount=$5, sapo_synced_at=now() WHERE id=$1 AND sapo_user_id IS NULL RETURNING id',
        [o.user_id, su.id, su.name, su.can_create_orders, su.can_discount],
      );
      if (!done) {
        results.push({ ...o, status: 'already_linked', sapo: undefined });
        continue;
      }
      await audit(me, 'USER_SAPO_LINK', 'user', o.user_id, { sapo_user_id: null }, { sapo_user_id: su.id, can_create_orders: su.can_create_orders, can_discount: su.can_discount, auto: true });
      results.push(o);
    } catch (e) {
      // Tài khoản Sapo vừa được gắn cho người khác (chỉ mục duy nhất): để Quản trị chọn tay
      if ((e as { code?: string }).code !== '23505') throw e;
      results.push({ ...o, status: 'ambiguous', sapo: undefined, candidates: [o.sapo] });
    }
  }
  await syncStaffSapoRights(sapoUsers);
  const count = (st: LinkOutcome['status']): number => results.filter((r) => r.status === st).length;
  c.header('Cache-Control', 'private, no-store');
  return c.json({ linked: count('linked'), already_linked: count('already_linked'), ambiguous: count('ambiguous'), no_match: count('no_match'), results });
});

/** Gắn tài khoản Sapo và kho cho một người: mã phải có thật trên Sapo, mỗi tài khoản Sapo chỉ gắn cho một người. */
userRoutes.put('/:id/sapo', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({
    sapo_user_id: z.string().regex(/^\d{1,20}$/, 'Mã tài khoản Sapo không hợp lệ').nullable(),
    location_ids: z.array(z.string().regex(/^\d{1,20}$/, 'Mã kho không hợp lệ')).max(50),
    /** Kho chính (một trong location_ids). Bỏ trống thì giữ kho chính cũ nếu vẫn còn trong danh sách kho */
    default_location_id: z.string().regex(/^\d{1,20}$/, 'Mã kho không hợp lệ').nullable().optional(),
  }));
  const old = await one<{ sapo_user_id: string | null; locations: string[] | null; default_location: string | null }>(
    `SELECT sapo_user_id::text AS sapo_user_id, sapo_default_location_id::text AS default_location, (SELECT array_agg(l.location_id::text ORDER BY l.location_id) FROM user_sapo_locations l WHERE l.user_id = users.id) AS locations FROM users WHERE id=$1`,
    [id],
  );
  if (!old) throw new HttpError(404, 'Không thấy người dùng');
  const locationIds = [...new Set(b.location_ids)].sort((x, y) => x.length - y.length || x.localeCompare(y));
  // Kho mà chưa chọn tài khoản Sapo thì người đó vẫn không tạo được đơn: báo ngay để Quản trị không tưởng đã gắn xong
  if (b.sapo_user_id === null && locationIds.length) throw new HttpError(400, 'Chưa chọn tài khoản Sapo. Chọn tài khoản Sapo của người này rồi mới lưu kho.');
  if (b.default_location_id && !locationIds.includes(b.default_location_id)) throw new HttpError(400, 'Kho chính phải là một trong các kho đã chọn');
  const wantedDefault = b.default_location_id !== undefined ? b.default_location_id : old.default_location;
  // Chỉ một kho thì kho đó luôn là kho mặc định, không cần lưu kho chính
  const defaultLocationId = locationIds.length > 1 && wantedDefault && locationIds.includes(wantedDefault) ? wantedDefault : null;
  let name: string | null = null;
  let canCreate = false;
  let canDiscount = false;
  if (b.sapo_user_id !== null || locationIds.length) {
    const live = await liveSapoLists();
    if (b.sapo_user_id !== null) {
      const su = live.users.find((u) => u.id === b.sapo_user_id);
      if (!su) throw new HttpError(400, 'Không thấy tài khoản Sapo này');
      name = su.name;
      canCreate = su.can_create_orders;
      canDiscount = su.can_discount;
    }
    const known = new Set(live.locations.map((l) => l.id));
    if (locationIds.some((l) => !known.has(l))) throw new HttpError(400, 'Có kho không tồn tại trên Sapo');
  }
  if (b.sapo_user_id !== null && await one('SELECT 1 FROM users WHERE sapo_user_id=$1 AND id <> $2', [b.sapo_user_id, id])) {
    throw new HttpError(409, 'Tài khoản Sapo này đã gắn cho người khác');
  }
  try {
  await withTx(async (cl) => {
    await cl.query('UPDATE users SET sapo_user_id=$2, sapo_user_name=$3, sapo_can_create_orders=$4, sapo_can_discount=$5, sapo_default_location_id=$6, sapo_synced_at=now() WHERE id=$1', [id, b.sapo_user_id, name, canCreate, canDiscount, defaultLocationId]);
    await cl.query('DELETE FROM user_sapo_locations WHERE user_id=$1', [id]);
    if (locationIds.length) await cl.query('INSERT INTO user_sapo_locations (user_id, location_id) SELECT $1, x FROM unnest($2::bigint[]) AS x', [id, locationIds]);
  });
  } catch (e) {
    // Hai yêu cầu cùng lúc gắn một tài khoản Sapo cho hai người: chỉ mục duy nhất chặn
    if ((e as { code?: string }).code === '23505') throw new HttpError(409, 'Tài khoản Sapo này đã gắn cho người khác');
    throw e;
  }
  // Nhật ký chỉ ghi mã, không ghi tên
  await audit(c.get('user').id, 'USER_SAPO_LINK', 'user', id, { sapo_user_id: old.sapo_user_id, location_ids: old.locations ?? [], default_location_id: old.default_location }, { sapo_user_id: b.sapo_user_id, location_ids: locationIds, default_location_id: defaultLocationId, can_create_orders: canCreate });
  return c.json({ ok: true, can_create_orders: canCreate });
});

// ---- Phân quyền trong bot (mục Cài đặt > Phân quyền kiểu Pancake) ----
type AccessRole = 'admin' | 'manager' | 'lead' | 'agent';
const RANK: Record<AccessRole, number> = { agent: 1, lead: 2, manager: 3, admin: 4 };

/** Vai cao nhất của một người: Quản trị/Quản lý theo users.role, còn lại theo phạm vi gian; không có gì = null (Mất quyền). */
export function topAccessRole(userRole: string, scopes: { role: AccessRole }[]): AccessRole | null {
  if (userRole === 'admin' || userRole === 'manager') return userRole;
  if (userRole === 'reviewer') return 'lead';
  return scopes.reduce<AccessRole | null>((best, s) => (!best || RANK[s.role] > RANK[best] ? s.role : best), null);
}

userRoutes.get('/access', async (c) => {
  const users = await query<{ id: number; display_name: string; lark_email: string | null; last_login_at: string | null; role: string; hub: boolean }>(
    'SELECT id, display_name, lark_email, last_login_at, role, (hub_user_id IS NOT NULL) AS hub FROM users WHERE active ORDER BY display_name',
  );
  const scopes = await query<{ user_id: number; role: AccessRole; all_pages: boolean; page_codes: string[] }>('SELECT user_id, role, all_pages, page_codes FROM user_scopes');
  return c.json({
    users: users.map((u) => {
      const mine = scopes.filter((s) => Number(s.user_id) === Number(u.id)).map((s) => ({ role: s.role, all: s.all_pages, codes: s.page_codes }));
      return { id: Number(u.id), display_name: u.display_name, lark_email: u.lark_email, last_login_at: u.last_login_at, role: topAccessRole(u.role, mine), scopes: mine, editable: !u.hub };
    }),
  });
});

/** Cấp hoặc thu quyền: role null = Mất quyền. Quản trị, Quản lý áp mọi gian; Trưởng nhóm CS, Chăm sóc khách theo danh sách gian. */
userRoutes.put('/:id/access', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({
    role: z.enum(['admin', 'manager', 'lead', 'agent']).nullable(),
    all_pages: z.boolean().default(false),
    page_codes: z.array(z.string().trim().min(1).max(20)).max(200).default([]),
  }));
  const me = c.get('user');
  if (id === me.id) throw new HttpError(409, 'Không tự đổi quyền của chính mình');
  const old = await one<{ role: string; active: boolean; hub: boolean }>('SELECT role, active, (hub_user_id IS NOT NULL) AS hub FROM users WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy người dùng');
  if (old.hub) throw new HttpError(409, 'Người này vào từ Hub, quyền do Hub cấp');
  const codes = [...new Set(b.page_codes)];
  const scoped = b.role === 'lead' || b.role === 'agent';
  if (scoped && !b.all_pages) {
    if (!codes.length) throw new HttpError(400, 'Chọn ít nhất một gian, hoặc chọn tất cả gian');
    const found = await query<{ code: string }>('SELECT code FROM pages WHERE code = ANY($1::text[])', [codes]);
    if (found.length !== codes.length) throw new HttpError(400, 'Có ký hiệu gian không tồn tại');
  }
  const before = await query('SELECT role, all_pages, page_codes FROM user_scopes WHERE user_id=$1', [id]);
  // Một giao dịch: lỗi giữa chừng không làm người đó mất quyền; khoá các dòng Quản trị để hai yêu cầu cùng lúc không cùng bỏ Quản trị cuối
  await withTx(async (cl) => {
    if (old.role === 'admin' && b.role !== 'admin') {
      const admins = await cl.query<{ id: string }>("SELECT id FROM users WHERE role='admin' AND active FOR UPDATE");
      if (!admins.rows.some((r) => Number(r.id) !== id)) throw new HttpError(409, 'Phải còn ít nhất một Quản trị đang hoạt động');
    }
    // Quản trị, Quản lý: users.role mang quyền mọi gian; vai theo gian nằm ở user_scopes (source 'bot'); Mất quyền: 'agent' không phạm vi
    await cl.query('UPDATE users SET role=$2 WHERE id=$1', [id, b.role === 'admin' || b.role === 'manager' ? b.role : 'agent']);
    await cl.query("DELETE FROM user_scopes WHERE user_id=$1 AND source='bot'", [id]);
    if (scoped) await cl.query("INSERT INTO user_scopes (user_id, role, all_pages, page_codes, source) VALUES ($1,$2,$3,$4,'bot')", [id, b.role, b.all_pages, b.all_pages ? [] : codes]);
    await cl.query('DELETE FROM sessions WHERE user_id=$1', [id]); // vào lại để nhận quyền mới
  });
  await audit(me.id, 'USER_ACCESS', 'user', id, { role: old.role, scopes: before }, { role: b.role, all_pages: b.all_pages, page_codes: scoped ? codes : [] });
  return c.json({ ok: true });
});

userRoutes.post('/', async (c) => {
  const b = await parseBody(c, z.object({ username, display_name: z.string().trim().min(1).max(80), role: z.enum(['admin', 'reviewer']), password: password.optional(), lark_email: email.nullish() }));
  if (!b.password && !b.lark_email) throw new HttpError(400, 'Cần mật khẩu hoặc email Lark để người này đăng nhập được');
  await assertEmailFree(b.lark_email, null);
  const row = await one<{ id: number }>(
    `INSERT INTO users (username, display_name, role, password_hash, lark_email, allow_password) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (username) DO NOTHING RETURNING id`,
    [b.username, b.display_name, b.role, b.password ? hashPassword(b.password) : null, b.lark_email ?? null, !!b.password],
  );
  if (!row) throw new HttpError(409, 'Tên đăng nhập đã có');
  await audit(c.get('user').id, 'USER_CREATE', 'user', row.id, undefined, { username: b.username, role: b.role, lark_email: b.lark_email ?? null });
  return c.json({ ok: true, id: row.id });
});

/** Email Lark là khoá nhận diện khi đăng nhập Lark nên không được trùng giữa hai người. */
async function assertEmailFree(email: string | null | undefined, exceptId: number | null): Promise<void> {
  if (!email) return;
  const dup = await one('SELECT 1 FROM users WHERE lower(lark_email)=lower($1) AND ($2::bigint IS NULL OR id <> $2)', [email, exceptId]);
  if (dup) throw new HttpError(409, 'Email Lark này đã gắn cho người khác');
}

/** Không để hệ thống mất hết Quản trị đang hoạt động. */
async function assertAnotherAdmin(exceptId: number): Promise<void> {
  const r = await one<{ n: number }>("SELECT count(*)::int AS n FROM users WHERE role='admin' AND active AND id <> $1", [exceptId]);
  if (!r || r.n < 1) throw new HttpError(409, 'Phải còn ít nhất một Quản trị đang hoạt động');
}

userRoutes.patch('/:id', async (c) => {
  const id = idParam(c);
  const b = await parseBody(c, z.object({ display_name: z.string().trim().min(1).max(80), role: z.enum(['admin', 'reviewer']), lark_email: email.nullable(), active: z.boolean(), password }).partial());
  const old = await one<Record<string, unknown> & { role: string; active: boolean }>('SELECT * FROM users WHERE id=$1', [id]);
  if (!old) throw new HttpError(404, 'Không thấy người dùng');
  const losingAdmin = old.role === 'admin' && old.active && ((b.role && b.role !== 'admin') || b.active === false);
  if (losingAdmin) await assertAnotherAdmin(id);
  if (b.lark_email) await assertEmailFree(b.lark_email, id);

  const patch: Record<string, unknown> = { display_name: b.display_name, role: b.role, lark_email: b.lark_email, active: b.active };
  if (b.lark_email !== undefined && b.lark_email !== old.lark_email) patch.lark_open_id = null; // đổi email thì gắn lại Lark từ đầu
  if (b.password) Object.assign(patch, { password_hash: hashPassword(b.password), failed_logins: 0, locked_until: null });
  const upd = buildUpdate('users', id, patch, false);
  if (!upd) return c.json({ ok: true });
  await query(upd.text.replace('RETURNING *', ''), upd.params);
  if (b.active === false || b.role || b.password) await query('DELETE FROM sessions WHERE user_id=$1', [id]);
  await audit(
    c.get('user').id,
    'USER_UPDATE',
    'user',
    id,
    { role: old.role, active: old.active, display_name: old.display_name },
    { role: b.role, active: b.active, display_name: b.display_name, lark_email: b.lark_email, password_changed: !!b.password },
  );
  return c.json({ ok: true });
});

userRoutes.post('/:id/reset-password', async (c) => {
  const id = idParam(c);
  const temp = randomToken(9);
  const row = await one<{ id: number }>('UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL WHERE id=$1 RETURNING id', [id, hashPassword(temp)]);
  if (!row) throw new HttpError(404, 'Không thấy người dùng');
  await query('DELETE FROM sessions WHERE user_id=$1', [id]);
  await audit(c.get('user').id, 'USER_RESET_PASSWORD', 'user', id);
  return c.json({ ok: true, temp_password: temp });
});
