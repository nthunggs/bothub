// Cấu hình chế độ xoay vòng: chỉ lưu và đọc ra. Máy chia hội thoại tự động làm ở đợt sau; đọc cấu hình qua loadRotation().
import type pg from 'pg';
import { z } from 'zod';
import { one, query, withTx } from '../../db/index.js';
import { roleRank, type Role } from '../access.js';
import { HttpError } from '../util.js';
import { loadStaff, type PageInfo, type StaffRow } from './page-access.js';

export const MODES = ['off', 'self', 'group', 'custom'] as const;
export type Mode = (typeof MODES)[number];
export const SPLIT_MODES = ['even', 'online_only', 'prefer_online'] as const;
export const STAFF_STATUSES = ['available', 'away', 'lock'] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];

const toggleLimit = z.object({ enabled: z.boolean().default(false), limit: z.number().int().min(1).max(500).default(10) });
const extraAssign = z.object({
  enabled: z.boolean().default(false),
  after_minutes: z.number().int().min(1).max(1440).default(10),
  retries: z.number().int().min(1).max(10).default(1),
});

export const configSchema = z.object({
  // Quyền xem
  view_own_only: z.boolean().default(false),
  view_include_unassigned: z.boolean().default(false),
  view_outside_all: z.boolean().default(true),
  // Nhân viên tự phân công
  auto_assign_first_replier: z.boolean().default(false),
  // Phân công theo nhóm
  group_transfer: z.boolean().default(false),
  /** Vị trí (từ 0) của nhóm nhận hội thoại mới trong danh sách nhóm; null = không cố định */
  fixed_group_index: z.number().int().min(0).max(49).nullable().default(null),
  // Tuỳ chọn tài khoản
  split_mode: z.enum(SPLIT_MODES).default('even'),
  shuffle: z.boolean().default(false),
  primary_count: z.number().int().min(0).max(5).default(1),
  extra_assign: extraAssign.prefault({}),
  max_waiting: toggleLimit.prefault({}),
  assign_time: z.enum(['full', 'work_hours']).default('full'),
  auto_shift: z.boolean().default(false),
});
export type RotationConfig = z.infer<typeof configSchema>;

/** Các khoá cấu hình là "quyền xem": chỉ Quản trị đổi. */
export const VIEW_KEYS = ['view_own_only', 'view_include_unassigned', 'view_outside_all'] as const;

const userId = z.number().int().positive();
const shiftMember = z.object({ user_id: userId, weight: z.number().int().min(1).max(100).default(1), status: z.enum(STAFF_STATUSES).default('available') });

export const savePayload = z.object({
  mode: z.enum(MODES),
  config: configSchema,
  staff: z.array(z.object({ user_id: userId, weight: z.number().int().min(1).max(100).default(1), for_messages: z.boolean().default(true), for_comments: z.boolean().default(true) })).max(200).optional(),
  groups: z.array(z.object({ id: z.number().int().positive().optional(), name: z.string().trim().min(1, 'Tên nhóm đang trống').max(40), weight: z.number().int().min(1).max(100).default(1), user_ids: z.array(userId).max(200) })).max(50).optional(),
  shifts: z
    .array(
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().trim().min(1, 'Tên ca đang trống').max(40),
        weekdays: z.array(z.number().int().min(0).max(6)).min(1, 'Ca phải có ít nhất một ngày').max(7),
        start_min: z.number().int().min(0).max(1439),
        end_min: z.number().int().min(1).max(1440),
        split_mode: z.enum(SPLIT_MODES).default('even'),
        members: z.array(shiftMember).max(200),
      }).refine((s) => s.end_min > s.start_min, 'Giờ kết thúc ca phải sau giờ bắt đầu'),
    )
    .max(20)
    .optional(),
});
export type SavePayload = z.infer<typeof savePayload>;

/** Mặc định khi gian chưa lưu cấu hình: nick Zalo cá nhân tắt phân công và chỉ xem phần được chia; các gian khác nhân viên tự phân công. */
export function defaultRule(platform: string): { mode: Mode; config: RotationConfig } {
  const base = configSchema.parse({});
  if (platform === 'zalo_personal') return { mode: 'off', config: { ...base, view_own_only: true } };
  return { mode: 'self', config: { ...base, auto_assign_first_replier: true } };
}

export interface Rotation {
  mode: Mode;
  config: RotationConfig;
  saved: boolean;
  staff: { user_id: number; weight: number; for_messages: boolean; for_comments: boolean }[];
  groups: { id: number; name: string; weight: number; user_ids: number[] }[];
  shifts: { id: number; name: string; weekdays: number[]; start_min: number; end_min: number; split_mode: string; members: z.infer<typeof shiftMember>[] }[];
  statuses: Record<number, StaffStatus>;
}

export async function loadRotation(page: PageInfo): Promise<Rotation> {
  const rule = await one<{ mode: Mode; config: unknown }>('SELECT mode, config FROM assign_rules WHERE page_id=$1', [page.id]);
  const def = defaultRule(page.platform);
  const parsed = rule ? configSchema.safeParse(rule.config) : null;
  const staff = await query<{ user_id: number; weight: number; for_messages: boolean; for_comments: boolean }>(
    'SELECT user_id, weight, for_messages, for_comments FROM assign_staff WHERE page_id=$1 ORDER BY position, user_id',
    [page.id],
  );
  const groups = await query<{ id: number; name: string; weight: number; user_ids: number[] }>(
    `SELECT g.id, g.name, g.weight, COALESCE(array_agg(m.user_id ORDER BY m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}') AS user_ids
     FROM assign_groups g LEFT JOIN assign_group_members m ON m.group_id = g.id WHERE g.page_id=$1 GROUP BY g.id ORDER BY g.position, g.id`,
    [page.id],
  );
  const shifts = await query<Rotation['shifts'][number]>(
    'SELECT id, name, weekdays, start_min, end_min, split_mode, members FROM staff_shifts WHERE page_id=$1 ORDER BY position, id',
    [page.id],
  );
  const st = await query<{ user_id: number; status: StaffStatus }>('SELECT user_id, status FROM staff_status WHERE page_id=$1', [page.id]);
  return {
    mode: rule?.mode ?? def.mode,
    config: parsed?.success ? parsed.data : def.config,
    saved: !!rule,
    staff: staff.map((s) => ({ ...s, user_id: Number(s.user_id) })),
    groups: groups.map((g) => ({ ...g, id: Number(g.id), user_ids: g.user_ids.map(Number) })),
    shifts: shifts.map((s) => ({ ...s, id: Number(s.id), weekdays: s.weekdays.map(Number) })),
    statuses: Object.fromEntries(st.map((s) => [Number(s.user_id), s.status])),
  };
}

/** Vai tối thiểu cho từng phần thay đổi: đổi chế độ cần Quản lý, đổi quyền xem cần Quản trị, còn lại Trưởng nhóm CS. */
export function requiredRole(current: { mode: Mode; config: RotationConfig }, next: { mode: Mode; config: RotationConfig }): Role {
  if (VIEW_KEYS.some((k) => current.config[k] !== next.config[k])) return 'admin';
  if (current.mode !== next.mode) return 'manager';
  return 'lead';
}

/** Kiểm chéo cấu hình; trả câu báo lỗi hoặc null. */
export function configProblem(p: SavePayload): string | null {
  if (p.config.view_include_unassigned && p.config.max_waiting.enabled) return 'Không dùng được "Được chia cho mình và chưa được chia cho ai" khi bật giới hạn hội thoại chờ đọc';
  if (p.config.fixed_group_index !== null && p.config.fixed_group_index >= (p.groups?.length ?? 50)) return 'Nhóm nhận hội thoại cố định không có trong danh sách nhóm';
  for (const s of p.shifts ?? []) if (new Set(s.members.map((m) => m.user_id)).size !== s.members.length) return `Ca "${s.name}" có người bị thêm hai lần`;
  if (p.staff && new Set(p.staff.map((s) => s.user_id)).size !== p.staff.length) return 'Danh sách tài khoản có người bị thêm hai lần';
  return null;
}

/** Mọi id người trong payload phải là người có quyền với gian. */
export function unknownUsers(p: SavePayload, staff: StaffRow[]): number[] {
  const ok = new Set(staff.map((s) => s.id));
  const ids = new Set<number>([
    ...(p.staff ?? []).map((s) => s.user_id),
    ...(p.groups ?? []).flatMap((g) => g.user_ids),
    ...(p.shifts ?? []).flatMap((s) => s.members.map((m) => m.user_id)),
  ]);
  return [...ids].filter((i) => !ok.has(i));
}

export interface SaveResult {
  before: Rotation;
  after: Rotation;
}

export async function saveRotation(page: PageInfo, role: Role, userIdSaving: number, p: SavePayload): Promise<SaveResult> {
  const before = await loadRotation(page);
  const need = requiredRole(before, { mode: p.mode, config: p.config });
  if (roleRank(role) < roleRank(need)) {
    throw new HttpError(403, need === 'admin' ? 'Chỉ Quản trị đổi được quyền xem' : 'Chỉ Quản lý trở lên đổi được chế độ phân công');
  }
  const problem = configProblem(p);
  if (problem) throw new HttpError(400, problem);
  const bad = unknownUsers(p, await loadStaff(page));
  if (bad.length) throw new HttpError(400, 'Có tài khoản không còn quyền với gian này, tải lại rồi thử tiếp');
  await withTx(async (cx) => {
    await cx.query(
      `INSERT INTO assign_rules (page_id, mode, config, updated_by, updated_at) VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (page_id) DO UPDATE SET mode=EXCLUDED.mode, config=EXCLUDED.config, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [page.id, p.mode, JSON.stringify(p.config), userIdSaving],
    );
    if (p.staff) {
      await cx.query('DELETE FROM assign_staff WHERE page_id=$1', [page.id]);
      for (const [i, s] of p.staff.entries()) {
        await cx.query('INSERT INTO assign_staff (page_id, user_id, weight, for_messages, for_comments, position) VALUES ($1,$2,$3,$4,$5,$6)', [page.id, s.user_id, s.weight, s.for_messages, s.for_comments, i]);
      }
    }
    if (p.groups) await saveGroups(cx, page.id, p.groups);
    if (p.shifts) await saveShifts(cx, page.id, p.shifts);
  });
  return { before, after: await loadRotation(page) };
}

async function saveGroups(cx: pg.PoolClient, pageId: number, groups: NonNullable<SavePayload['groups']>): Promise<void> {
  const keep = groups.flatMap((g) => (g.id ? [g.id] : []));
  const mine = await cx.query<{ id: number }>('SELECT id FROM assign_groups WHERE page_id=$1', [pageId]);
  const own = new Set(mine.rows.map((r) => Number(r.id)));
  if (keep.some((id) => !own.has(id))) throw new HttpError(400, 'Có nhóm đã bị xoá, tải lại rồi thử tiếp');
  await cx.query('DELETE FROM assign_groups WHERE page_id=$1 AND NOT (id = ANY($2::bigint[]))', [pageId, keep]);
  for (const [i, g] of groups.entries()) {
    let id = g.id;
    if (id) await cx.query('UPDATE assign_groups SET name=$2, weight=$3, position=$4 WHERE id=$1', [id, g.name, g.weight, i]);
    else id = Number((await cx.query<{ id: number }>('INSERT INTO assign_groups (page_id, name, weight, position) VALUES ($1,$2,$3,$4) RETURNING id', [pageId, g.name, g.weight, i])).rows[0]!.id);
    await cx.query('DELETE FROM assign_group_members WHERE group_id=$1', [id]);
    if (g.user_ids.length) await cx.query('INSERT INTO assign_group_members (group_id, user_id) SELECT $1, x FROM unnest($2::bigint[]) AS x ON CONFLICT DO NOTHING', [id, [...new Set(g.user_ids)]]);
  }
}

async function saveShifts(cx: pg.PoolClient, pageId: number, shifts: NonNullable<SavePayload['shifts']>): Promise<void> {
  const keep = shifts.flatMap((s) => (s.id ? [s.id] : []));
  const mine = await cx.query<{ id: number }>('SELECT id FROM staff_shifts WHERE page_id=$1', [pageId]);
  const own = new Set(mine.rows.map((r) => Number(r.id)));
  if (keep.some((id) => !own.has(id))) throw new HttpError(400, 'Có ca đã bị xoá, tải lại rồi thử tiếp');
  await cx.query('DELETE FROM staff_shifts WHERE page_id=$1 AND NOT (id = ANY($2::bigint[]))', [pageId, keep]);
  for (const [i, s] of shifts.entries()) {
    const days = [...new Set(s.weekdays)].sort();
    if (s.id) {
      await cx.query('UPDATE staff_shifts SET name=$2, weekdays=$3, start_min=$4, end_min=$5, split_mode=$6, members=$7, position=$8 WHERE id=$1', [s.id, s.name, days, s.start_min, s.end_min, s.split_mode, JSON.stringify(s.members), i]);
    } else {
      await cx.query('INSERT INTO staff_shifts (page_id, name, weekdays, start_min, end_min, split_mode, members, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [pageId, s.name, days, s.start_min, s.end_min, s.split_mode, JSON.stringify(s.members), i]);
    }
  }
}

/** Đổi trạng thái nhận của một người: tự đổi Đang nhận / Tạm vắng; Khoá nhận chỉ Trưởng nhóm CS trở lên đặt và gỡ. */
export async function setStaffStatus(page: PageInfo, role: Role, actorId: number, targetId: number, status: StaffStatus): Promise<StaffStatus> {
  const lead = roleRank(role) >= roleRank('lead');
  const self = actorId === targetId;
  if (!lead && !self) throw new HttpError(403, 'Chỉ đổi được trạng thái của chính mình');
  const staff = await loadStaff(page);
  if (!staff.some((s) => s.id === targetId)) throw new HttpError(404, 'Người này không có quyền với gian');
  const cur = (await one<{ status: StaffStatus }>('SELECT status FROM staff_status WHERE page_id=$1 AND user_id=$2', [page.id, targetId]))?.status ?? 'available';
  if (!lead && (status === 'lock' || cur === 'lock')) throw new HttpError(403, 'Khoá nhận do Trưởng nhóm CS trở lên đặt và gỡ');
  const before = cur;
  await query(
    `INSERT INTO staff_status (page_id, user_id, status, updated_by, updated_at) VALUES ($1,$2,$3,$4, now())
     ON CONFLICT (page_id, user_id) DO UPDATE SET status=EXCLUDED.status, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [page.id, targetId, status, actorId],
  );
  return before;
}
