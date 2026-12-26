import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';

const port = Number.parseInt(process.env.LOCAL_PG_PORT ?? '5432', 10);
const dbName = process.env.LOCAL_PG_DB ?? 'krikbuzz_live';
const dataDir = path.resolve(process.cwd(), '.pgdata');

async function main(): Promise<void> {
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: true,
    onLog: (msg) => {
      const trimmed = msg.trim();
      if (trimmed) {
        console.log(`[local-postgres] ${trimmed}`);
      }
    },
    onError: (err) => {
      console.error('[local-postgres] error:', err);
    },
  });

  const pgVersionFile = path.join(dataDir, 'PG_VERSION');
  if (!fs.existsSync(pgVersionFile)) {
    console.log(`[local-postgres] Initializing PostgreSQL cluster at ${dataDir}...`);
    await pg.initialise();
  }

  console.log(`[local-postgres] Starting PostgreSQL on 127.0.0.1:${port}...`);
  await pg.start();

  try {
    await pg.createDatabase(dbName);
    console.log(`[local-postgres] Created database "${dbName}".`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.toLowerCase().includes('already exists')) {
      console.log(`[local-postgres] Database "${dbName}" already exists.`);
    } else {
      throw error;
    }
  }

  console.log(
    `[local-postgres] Ready! DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:${port}/${dbName}?schema=public`,
  );

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n[local-postgres] Received ${signal}, stopping PostgreSQL cleanly...`);
    await pg.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[local-postgres] Fatal error:', err);
  process.exit(1);
});
