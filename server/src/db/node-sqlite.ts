import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface SqliteLikeStatement {
  run: (...params: unknown[]) => { changes: number; lastInsertRowid: number | bigint };
  get: (...params: unknown[]) => unknown;
  all: (...params: unknown[]) => unknown[];
}

export interface SqliteLikeDatabase {
  prepare: (sql: string) => SqliteLikeStatement;
  exec: (sql: string) => unknown;
  pragma: (source: string) => unknown;
  transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => T;
  close: () => void;
}

/**
 * Compatibility wrapper around Node 22+'s built-in `node:sqlite` (`DatabaseSync`)
 * used automatically only when `better-sqlite3`'s native addon fails to load
 * (or when `USE_NODE_SQLITE=1` is explicitly set).
 */
export function openNodeSqliteDatabase(filePath: string): SqliteLikeDatabase {
  const mod = require('node:sqlite') as {
    DatabaseSync: new (path: string) => {
      prepare: (sql: string) => {
        run: (...args: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
        get: (...args: unknown[]) => unknown;
        all: (...args: unknown[]) => unknown[];
      };
      exec: (sql: string) => void;
      close: () => void;
    };
  };
  const raw = new mod.DatabaseSync(filePath);

  const normalize = (args: unknown[]): unknown[] =>
    args.length === 1 && Array.isArray(args[0]) ? args[0] : args;

  const wrapper: SqliteLikeDatabase = {
    prepare(sql: string): SqliteLikeStatement {
      const stmt = raw.prepare(sql);
      return {
        run: (...params: unknown[]) => {
          const r = stmt.run(...normalize(params));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
        get: (...params: unknown[]) => stmt.get(...normalize(params)),
        all: (...params: unknown[]) => stmt.all(...normalize(params)),
      };
    },
    exec(sql: string) {
      raw.exec(sql);
      return wrapper;
    },
    pragma(source: string) {
      raw.exec(`PRAGMA ${source}`);
      return undefined;
    },
    transaction<T extends (...args: unknown[]) => unknown>(fn: T): T {
      const wrapped = ((...args: unknown[]) => {
        raw.exec('BEGIN');
        try {
          const result = fn(...args);
          raw.exec('COMMIT');
          return result;
        } catch (err) {
          raw.exec('ROLLBACK');
          throw err;
        }
      }) as T;
      return wrapped;
    },
    close() {
      raw.close();
    },
  };

  return wrapper;
}
