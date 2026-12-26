import { Client } from 'pg';

/**
 * Holds a PostgreSQL session-level advisory lock on a dedicated `pg.Client`
 * connection so that only one match simulator worker can drive a given match
 * across multiple Node.js processes.
 *
 * A dedicated connection is required because Prisma's connection pool reuses
 * connections across queries, whereas session-level advisory locks live for the
 * lifetime of the specific PostgreSQL backend session that acquired them.
 */
export class PostgresAdvisoryLock {
  private client: Client | null = null;
  private held = false;

  constructor(
    private readonly databaseUrl: string,
    private readonly lockKey: number,
  ) {}

  async tryAcquire(): Promise<boolean> {
    if (this.held) {
      return true;
    }

    const client = new Client({ connectionString: this.databaseUrl });
    await client.connect();

    // Prevent unhandled error crashes if the DB disconnects while holding the lock.
    client.on('error', (err) => {
      console.error('[AdvisoryLock] Dedicated pg client error:', err.message);
      this.held = false;
    });

    try {
      const result = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [this.lockKey],
      );
      const locked = Boolean(result.rows[0]?.locked);
      if (locked) {
        this.client = client;
        this.held = true;
        return true;
      }

      await client.end().catch(() => undefined);
      return false;
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
  }

  isHeld(): boolean {
    return this.held;
  }

  async release(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.held = false;
    if (!client) {
      return;
    }

    try {
      await client.query('SELECT pg_advisory_unlock($1)', [this.lockKey]);
    } catch {
      // Closing the session automatically releases session-level advisory locks.
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}

export function hashMatchLockKey(matchId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < matchId.length; i++) {
    hash ^= matchId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // Keep within signed 32-bit integer range for single-argument pg_try_advisory_lock(int4/int8).
  return Math.abs(hash | 0);
}
