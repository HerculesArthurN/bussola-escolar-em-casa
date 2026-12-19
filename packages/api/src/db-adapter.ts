import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { runInTransaction, type QueryResult, type SqlExecutor } from '../../projector/src/index.ts';

export interface PgClientLike {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  release(err?: Error | boolean): void;
}

export interface PgPoolLike {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}

export interface SqlExecutorWithExec extends SqlExecutor {
  exec?(sql: string): Promise<unknown>;
}

export interface ManagedDatabase {
  db: SqlExecutorWithExec;
  kind: 'postgres' | 'pglite';
  close(): Promise<void>;
}

export function createPgPoolExecutor(pool: PgPoolLike): SqlExecutorWithExec {
  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<QueryResult<T>> {
      const res = await pool.query<T>(sql, params);
      return { rows: res.rows };
    },
    async exec(sql: string): Promise<unknown> {
      return pool.query(sql);
    },
    async transaction<R>(fn: (tx: SqlExecutor) => Promise<R>): Promise<R> {
      const client = await pool.connect();
      const txExecutor: SqlExecutor = {
        async query<T = Record<string, unknown>>(
          sql: string,
          params?: unknown[],
        ): Promise<QueryResult<T>> {
          const res = await client.query<T>(sql, params);
          return { rows: res.rows };
        },
      };
      try {
        await client.query('BEGIN');
        const out = await fn(txExecutor);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error after primary failure
        }
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

export async function createDatabaseExecutorFromEnv(
  options: { databaseUrl?: string } = {},
): Promise<ManagedDatabase> {
  const databaseUrl = options.databaseUrl ?? process.env['DATABASE_URL'];
  if (databaseUrl && databaseUrl.trim() !== '') {
    const pgModuleName = 'pg';
    const pgMod = (await import(pgModuleName)) as {
      Pool?: new (config: { connectionString: string }) => PgPoolLike;
      default?: { Pool?: new (config: { connectionString: string }) => PgPoolLike };
    };
    const PoolCtor = pgMod.Pool ?? pgMod.default?.Pool;
    if (!PoolCtor) {
      throw new Error('Pacote "pg" não exporta Pool válido.');
    }
    const pool = new PoolCtor({ connectionString: databaseUrl });
    return {
      db: createPgPoolExecutor(pool),
      kind: 'postgres',
      close: async () => {
        await pool.end();
      },
    };
  }

  const pglite = new PGlite();
  return {
    db: pglite as unknown as SqlExecutorWithExec,
    kind: 'pglite',
    close: async () => {
      await pglite.close();
    },
  };
}

export interface FamilyRlsOptions {
  role?: 'bussola_app' | 'bussola_projector';
  enforceRole?: boolean;
}

export async function withFamilyRlsContext<R>(
  db: SqlExecutor,
  familyId: string,
  fn: (tx: SqlExecutor) => Promise<R>,
  opts: FamilyRlsOptions = {},
): Promise<R> {
  return runInTransaction(db, async (tx) => {
    await tx.query(`SELECT set_config('app.current_family_id', $1, true)`, [familyId]);
    if (opts.enforceRole) {
      const role = opts.role ?? 'bussola_app';
      await tx.query(`SET LOCAL ROLE ${role}`);
    }
    return fn(tx);
  });
}

export async function runMigrations(
  db: SqlExecutorWithExec,
  migrationsDir: string,
): Promise<string[]> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const appliedRes = await db.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations`,
  );
  const applied = new Set(appliedRes.rows.map((r) => r.filename));

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const newlyApplied: string[] = [];
  for (const filename of files) {
    if (applied.has(filename)) continue;
    const sql = readFileSync(resolve(migrationsDir, filename), 'utf8');
    if (typeof db.exec === 'function') {
      await db.exec(sql);
    } else {
      await db.query(sql);
    }
    await db.query(
      `INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING`,
      [filename],
    );
    newlyApplied.push(filename);
  }

  return newlyApplied;
}
