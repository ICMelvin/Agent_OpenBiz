import Database from "better-sqlite3";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const sourcePath = resolve(process.env.DATABASE_PATH || "./data/desk.sqlite");
const backupDirectory = resolve(process.argv[2] || dirname(sourcePath));
const timestamp = new Date().toISOString().replaceAll(":", "-");
const backupPath = join(backupDirectory, `desk-${timestamp}.sqlite`);

mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });

const database = new Database(sourcePath, { readonly: true, fileMustExist: true });
try {
  await database.backup(backupPath);
  chmodSync(backupPath, 0o600);
} finally {
  database.close();
}

console.log(`SQLite backup created: ${backupPath}`);
