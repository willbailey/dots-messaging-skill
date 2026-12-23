// Local preview and tests only. Never imported by the Worker.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
export function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    readFileSync(new URL("../drizzle/0000_room.sql", import.meta.url), "utf8"),
  );
  return {
    sql,
    prepare(query) {
      const stmt = sql.prepare(query);
      const bound = (...args) => ({
        first: async () => stmt.get(...args),
        run: async () => ({ meta: stmt.run(...args) }),
      });
      return { ...bound(), bind: bound };
    },
  };
}
