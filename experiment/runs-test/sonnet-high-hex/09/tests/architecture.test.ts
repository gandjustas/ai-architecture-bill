import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '..', 'src');
const CONTEXTS = ['users', 'catalog', 'orders', 'payments', 'notifications'];

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : full.endsWith('.ts') ? [full] : [];
  });
}

interface Import {
  file: string; // path relative to src, posix style
  spec: string; // import specifier as written
  target: string | null; // resolved path relative to src (no extension), null for packages
}

const posix = (p: string) => p.split(sep).join('/');

function importsOf(file: string): Import[] {
  const text = readFileSync(file, 'utf8');
  const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  return specs.map((spec) => ({
    file: posix(relative(SRC, file)),
    spec,
    target: spec.startsWith('.') ? posix(relative(SRC, resolve(dirname(file), spec))) : null,
  }));
}

const allImports = listFiles(SRC).flatMap(importsOf);
const contextOf = (path: string) => path.split('/')[0];

describe('architecture rules', () => {
  it('has the four bounded contexts', () => {
    for (const context of CONTEXTS) {
      expect(statSync(join(SRC, context)).isDirectory()).toBe(true);
    }
  });

  it('domain code depends on nothing but its own domain and the shared kernel', () => {
    const violations = allImports.filter((i) => {
      if (!/^[^/]+\/domain\//.test(i.file)) return false;
      if (i.target === null) return true; // any package or node: module
      return !(
        i.target.startsWith(`${contextOf(i.file)}/domain/`) || i.target.startsWith('shared/kernel/')
      );
    });
    expect(violations).toEqual([]);
  });

  it('application code (use cases, ports) does not touch frameworks, drivers or infrastructure', () => {
    const violations = allImports.filter((i) => {
      if (!/^[^/]+\/application\//.test(i.file)) return false;
      if (i.target === null) return true;
      const ownContext = contextOf(i.file);
      return !(
        i.target.startsWith(`${ownContext}/domain/`) ||
        i.target.startsWith(`${ownContext}/application/`) ||
        i.target === `${ownContext}/index` ||
        i.target === ownContext ||
        i.target.startsWith('shared/kernel/')
      );
    });
    expect(violations).toEqual([]);
  });

  it('contexts reach each other only through public index files, and only from infrastructure adapters', () => {
    const violations = allImports.filter((i) => {
      const from = contextOf(i.file);
      if (!CONTEXTS.includes(from) || i.target === null) return false;
      const to = contextOf(i.target);
      if (!CONTEXTS.includes(to) || to === from) return false;
      const viaPublicApi = i.target === to || i.target === `${to}/index`;
      const fromAdapter = i.file.startsWith(`${from}/infrastructure/`);
      return !(viaPublicApi && fromAdapter);
    });
    expect(violations).toEqual([]);
  });

  it('public context APIs are plain interfaces with no imports', () => {
    for (const context of CONTEXTS) {
      const index = join(SRC, context, 'index.ts');
      try {
        expect(importsOf(index)).toEqual([]);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  });

  it('HTTP controllers do not use the database or repositories', () => {
    const violations = allImports.filter((i) => {
      if (!/\/infrastructure\/http\//.test(i.file)) return false;
      if (i.target === null) return i.spec === 'pg';
      return (
        i.target.startsWith('infrastructure/db') ||
        /repository/.test(i.target) ||
        i.target.includes('/infrastructure/pg-')
      );
    });
    expect(violations).toEqual([]);
  });

  it('only the infrastructure layer imports pg', () => {
    const violations = allImports.filter(
      (i) =>
        i.spec === 'pg' &&
        !i.file.includes('/infrastructure/') &&
        !i.file.startsWith('infrastructure/') &&
        i.file !== 'composition-root.ts',
    );
    expect(violations).toEqual([]);
  });

  it('only HTTP adapters import express', () => {
    const violations = allImports.filter(
      (i) =>
        i.spec === 'express' &&
        !i.file.includes('/infrastructure/http/') &&
        !i.file.startsWith('infrastructure/http/') &&
        i.file !== 'composition-root.ts',
    );
    expect(violations).toEqual([]);
  });
});
