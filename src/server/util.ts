// Tiện ích dùng chung cho các route: lỗi HTTP, đọc và kiểm dữ liệu gửi lên, dựng câu UPDATE.
import type { Context } from 'hono';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 501 | 502 | 503,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Đọc JSON body rồi kiểm bằng zod; sai thì trả 400 kèm câu báo đầu tiên. */
export async function parseBody<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, 'Nội dung gửi lên không đọc được');
  }
  const res = schema.safeParse(raw);
  if (!res.success) {
    const issue = res.error.issues[0];
    const where = issue?.path.length ? ` (${issue.path.join('.')})` : '';
    throw new HttpError(400, `${issue?.message ?? 'Dữ liệu không hợp lệ'}${where}`);
  }
  return res.data;
}

export function parseQuery<S extends z.ZodTypeAny>(c: Context, schema: S): z.infer<S> {
  const res = schema.safeParse(c.req.query());
  if (!res.success) throw new HttpError(400, res.error.issues[0]?.message ?? 'Tham số không hợp lệ');
  return res.data;
}

export function idParam(c: Context, name = 'id'): number {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Mã không hợp lệ');
  return n;
}

/** Dựng UPDATE từ các khoá đã được code liệt kê sẵn (không bao giờ lấy tên cột từ người dùng). */
export function buildUpdate(table: string, id: number, patch: Record<string, unknown>, touchUpdatedAt = true): { text: string; params: unknown[] } | null {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (!/^[a-z_]+$/.test(k)) throw new Error('Tên cột không hợp lệ');
    params.push(v);
    sets.push(`${k}=$${params.length}`);
  }
  if (!sets.length) return null;
  params.push(id);
  return { text: `UPDATE ${table} SET ${sets.join(', ')}${touchUpdatedAt ? ', updated_at=now()' : ''} WHERE id=$${params.length} RETURNING *`, params };
}

/** Mốc 0 giờ hôm nay theo giờ Việt Nam, dùng trong SQL. */
export const TODAY_START_SQL = "(date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";
export const MONTH_START_SQL = "(date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')";

/** Chuỗi như "••••abcd" cho khoá đã lưu, không lộ khoá. */
export function safeLast4(getter: () => string): string | null {
  try {
    return getter().slice(-4);
  } catch {
    return null;
  }
}
