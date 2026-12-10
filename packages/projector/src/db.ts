import type { SqlExecutor } from './types.ts';

/**
 * Runs a callback inside an explicit SQL transaction, using `db.transaction`
 * when provided (e.g. PGlite) or falling back to BEGIN / COMMIT / ROLLBACK.
 */
export async function runInTransaction<R>(
  db: SqlExecutor,
  fn: (tx: SqlExecutor) => Promise<R>,
): Promise<R> {
  if (typeof db.transaction === 'function') {
    return db.transaction(fn);
  }
  await db.query('BEGIN');
  try {
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await db.query('ROLLBACK');
    } catch {
      // ignore rollback error after primary failure
    }
    throw err;
  }
}
