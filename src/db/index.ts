// Kết nối Postgres dùng chung. Dùng SQL thuần qua pg, không ORM.
import pg from 'pg';
import { env } from '../config.js';

const { Pool } = pg;

// BIGINT (count, id lớn) và NUMERIC (tiền) về số thay vì chuỗi. Giá trị đủ nhỏ để không mất độ chính xác.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

let pool: pg.Pool | null = null;

export function db(): pg.Pool {
  if (!pool) {
    pool = new Pool({ connectionString: env().DATABASE_URL, max: 8 });
  }
  return pool;
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await db().query<T>(text, params);
  return res.rows;
}

export async function one<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function getSetting<T = unknown>(key: string, fallback: T): Promise<T> {
  const row = await one<{ value: T }>('SELECT value FROM settings WHERE key=$1', [key]);
  return row ? row.value : fallback;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await query(
    'INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()',
    [key, JSON.stringify(value)],
  );
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = null;
}
