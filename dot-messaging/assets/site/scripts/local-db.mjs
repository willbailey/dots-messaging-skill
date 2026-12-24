// Local preview and tests only. Never imported by the Worker.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
// Mirror the deployment step. A legacy fixture applies this on upgrade,
// after the previous Worker has populated room_state on the same connection.
export function migrateHistory(sql) {
  for (const file of ["0001_owner_history.sql","0002_owner_protocol.sql"])
    sql.exec(readFileSync(new URL("../drizzle/"+file, import.meta.url), "utf8"));
}
export function database({legacy=false}={}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    readFileSync(new URL("../drizzle/0000_room.sql", import.meta.url), "utf8"),
  );
  if (!legacy) migrateHistory(sql);
  return localBinding(sql);
}
// Wrap an existing SQLite database without changing its schema or state.
// Migration fixtures can keep an earlier installer's exact database.
export function localBinding(sql) {
  return {
    sql,
    async batch(statements) {
      sql.exec("BEGIN IMMEDIATE");
      try {
        const results=statements.map(stmt=>stmt.runSync());
        sql.exec("COMMIT");
        return results;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
    prepare(query) {
      const stmt = sql.prepare(query);
      const bound = (...args) => ({
        first: async () => stmt.get(...args),
        all: async () => ({results:stmt.all(...args)}),
        runSync: () => ({meta:stmt.run(...args)}),
        run: async () => ({ meta: stmt.run(...args) }),
      });
      return { ...bound(), bind: bound };
    },
  };
}
