import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { db } from '../db/drizzle';

// Engine steps use the application pool themselves. Holding all of its connections for
// locks would leave no connection for the steps that need to finish to release those locks.
function createLockStore() {
  const pool = new Pool({
    ...db.$client.options,
    max: 4,
    // Starts must queue when all slots are occupied; timing out would strand an empty run.
    connectionTimeoutMillis: 0,
    allowExitOnIdle: true,
  });
  pool.on('error', (error) => console.error('[playbook-advance] Idle lock connection:', error));
  return pool;
}
let store: ReturnType<typeof createLockStore> | undefined;

export async function closePlaybookAdvanceLockStore(): Promise<void> {
  const current = store;
  store = undefined;
  await current?.end();
}

export function withPlaybookAdvanceLock<T>(runId: string, mode: 'wait', body: () => Promise<T>): Promise<T>;
export function withPlaybookAdvanceLock<T>(runId: string, mode: 'try', body: () => Promise<T>): Promise<T | undefined>;
export async function withPlaybookAdvanceLock<T>(
  runId: string,
  mode: 'wait' | 'try',
  body: () => Promise<T>,
): Promise<T | undefined> {
  const key = sql`hashtextextended(${'playbook-advance:' + runId.toLowerCase()}, 0)`;
  store ??= createLockStore();
  if (mode === 'try' && store.totalCount >= store.options.max && store.idleCount === 0) return undefined;
  const client = await store.connect();
  const session = drizzle(client);
  let releaseNormally = false;
  try {
    // Mastra initializes indexes concurrently. Do not keep a transaction open around
    // the engine: CREATE INDEX CONCURRENTLY can wait for that very transaction to end.
    if (mode === 'wait') {
      await session.execute(sql`SELECT pg_advisory_lock(${key})`);
    } else {
      const { rows } = await session.execute<{ locked: boolean }>(
        sql`SELECT pg_try_advisory_lock(${key}) AS locked`,
      );
      if (!rows[0]?.locked) {
        releaseNormally = true;
        return undefined;
      }
    }
    const result = await body();
    const { rows } = await session.execute<{ unlocked: boolean }>(
      sql`SELECT pg_advisory_unlock(${key}) AS unlocked`,
    );
    releaseNormally = rows[0]?.unlocked === true;
    if (!releaseNormally) throw new Error('Playbook advancement lost its run lock');
    return result;
  } finally {
    // On any exception disconnect: PostgreSQL releases the session lock, even if unlock failed.
    client.release(!releaseNormally);
  }
}
