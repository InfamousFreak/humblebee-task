import {open, type DB} from '@op-engineering/op-sqlite';
import {MIGRATIONS} from './schema';

let db: DB | null = null;

export async function initDb(): Promise<DB> {
  if (db) return db;
  // op-sqlite stores the file in the app-private databases dir -> survives reboot/force-stop.
  db = open({name: 'apiary.db'});
  await db.execute('PRAGMA journal_mode = WAL');
  await db.execute('PRAGMA foreign_keys = ON');
  const res = await db.execute('PRAGMA user_version');
  let current = Number(res.rows[0]?.user_version ?? 0);
  for (; current < MIGRATIONS.length; current++) {
    const stmts = MIGRATIONS[current];
    await db.transaction(async tx => {
      for (const s of stmts) await tx.execute(s);
    });
    await db.execute(`PRAGMA user_version = ${current + 1}`);
  }
  return db;
}

export function getDb(): DB {
  if (!db) throw new Error('DB not initialised');
  return db;
}
