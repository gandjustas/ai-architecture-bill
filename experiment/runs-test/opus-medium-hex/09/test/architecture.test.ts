import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../src');
const CONTEXTS = ['users', 'catalog', 'orders', 'payments', 'notifications'];
/** Published interfaces through which contexts may talk to each other. */
const PUBLISHED = [
  'catalog/application/catalog-api',
  'orders/application/order-payment-api',
  'orders/application/events',
  'payments/application/refund-api',
  'users/application/user-directory-api',
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

function imports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  return [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
}

const rel = (p: string) => relative(SRC, p).split(sep).join('/');
const resolveImport = (file: string, spec: string) => (spec.startsWith('.') ? rel(resolve(dirname(file), spec)) : spec);
const all = files(SRC).map((f) => ({ path: rel(f), deps: imports(f).map((s) => resolveImport(f, s)) }));

describe('hexagonal architecture rules', () => {
  it('domain depends only on its own domain and the shared domain kernel', () => {
    for (const f of all.filter((f) => /^(\w+)\/domain\//.test(f.path))) {
      const ctx = f.path.split('/')[0];
      for (const d of f.deps) {
        expect(d.startsWith(`${ctx}/domain/`) || d.startsWith('shared/domain/'), `${f.path} -> ${d}`).toBe(true);
      }
    }
  });

  it('application layer does not depend on frameworks, database or infrastructure', () => {
    for (const f of all.filter((f) => /^\w+\/application\//.test(f.path))) {
      const ctx = f.path.split('/')[0];
      for (const d of f.deps) {
        const ok = d.startsWith(`${ctx}/domain/`) || d.startsWith(`${ctx}/application/`) || d.startsWith('shared/domain/') || d.startsWith('shared/application/');
        expect(ok, `${f.path} -> ${d}`).toBe(true);
      }
    }
  });

  it('controllers do not touch the database or infrastructure', () => {
    for (const f of all.filter((f) => /\/http\//.test(f.path) || f.path.startsWith('http/'))) {
      for (const d of f.deps) {
        expect(d === 'pg' || d.includes('/infrastructure/') || d.includes('/domain/') && !d.startsWith('shared/'), `${f.path} -> ${d}`).toBe(false);
      }
    }
  });

  it('bounded contexts talk to each other only through published interfaces', () => {
    for (const f of all.filter((f) => CONTEXTS.includes(f.path.split('/')[0]))) {
      const ctx = f.path.split('/')[0];
      for (const d of f.deps) {
        const target = d.split('/')[0];
        if (!CONTEXTS.includes(target) || target === ctx) continue;
        expect(PUBLISHED.includes(d) && f.path.includes('/infrastructure/'), `${f.path} -> ${d}`).toBe(true);
      }
    }
  });
});
