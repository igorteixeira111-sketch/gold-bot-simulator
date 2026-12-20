// Emulação mínima de D1 sobre node:sqlite (Node >= 22.13) — apenas para testes.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Param = string | number | null;
const norm = (p: unknown[]): Param[] => p.map((x) => (x === undefined ? null : typeof x === 'boolean' ? (x ? 1 : 0) : (x as Param)));

export class FakeD1 {
  db = new DatabaseSync(':memory:');
  failNextBatch = false; // injeção de falha para testar atomicidade
  queries = 0;

  prepare(sql: string) {
    const self = this;
    const mk = (params: Param[]) => ({
      __sql: sql,
      __params: params,
      bind: (...p: unknown[]) => mk(norm(p)),
      async first<T>(col?: string): Promise<T | null> {
        self.queries++;
        const r = self.db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
        if (!r) return null;
        return (col ? r[col] : { ...r }) as T;
      },
      async all<T>() {
        self.queries++;
        const results = self.db.prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        self.queries++;
        const r = self.db.prepare(sql).run(...params);
        return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      },
    });
    return mk([]);
  }

  async batch(stmts: { __sql: string; __params: Param[] }[]) {
    this.queries++;
    if (this.failNextBatch) {
      this.failNextBatch = false;
      throw new Error('falha injetada no batch');
    }
    this.db.exec('BEGIN');
    try {
      const out = stmts.map((s) => {
        const r = this.db.prepare(s.__sql).run(...s.__params);
        return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      });
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  exec(sql: string) { this.db.exec(sql); }
  scalar<T = number>(sql: string, ...p: Param[]): T { return Object.values(this.db.prepare(sql).get(...p) as object)[0] as T; }
  rows<T = Record<string, unknown>>(sql: string, ...p: Param[]): T[] { return this.db.prepare(sql).all(...p).map((r) => ({ ...r })) as T[]; }
}

export function migratedDb(): FakeD1 {
  const d = new FakeD1();
  const dir = join(__dirname, '..', 'migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) d.exec(readFileSync(join(dir, f), 'utf8'));
  return d;
}
