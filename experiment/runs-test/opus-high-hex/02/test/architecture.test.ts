/**
 * Проверка архитектурных правил по импортам исходников:
 * - домен не зависит от Express, pg и любых внешних пакетов;
 * - application зависит только от домена и общих портов;
 * - контексты не импортируют друг друга (связываются только в bootstrap);
 * - HTTP-адаптеры не обращаются к инфраструктуре (БД) напрямую.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '..', 'src');
const CONTEXTS = ['users', 'catalog', 'orders', 'payments', 'notifications'] as const;

interface SourceFile {
  path: string; // относительно src, с прямыми слэшами
  imports: string[]; // относительные импорты разрешены в пути от src; пакеты — как есть
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
  });
}

const files: SourceFile[] = walk(SRC).map((full) => {
  const content = readFileSync(full, 'utf8');
  const specifiers = [...content.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  const imports = specifiers.map((s) =>
    s.startsWith('.') ? relative(SRC, resolve(dirname(full), s)).split(sep).join('/') : `pkg:${s}`,
  );
  return { path: relative(SRC, full).split(sep).join('/'), imports };
});

const layerOf = (p: string) => p.split('/')[1];
const contextOf = (p: string) => p.split('/')[0];

describe('architecture', () => {
  it('finds source files for every context', () => {
    for (const ctx of CONTEXTS) {
      expect(files.some((f) => f.path.startsWith(`${ctx}/domain/`))).toBe(true);
    }
  });

  it('domain layer has no external or outer-layer dependencies', () => {
    const violations = files
      .filter((f) => layerOf(f.path) === 'domain')
      .flatMap((f) =>
        f.imports
          .filter((i) => i.startsWith('pkg:') || !(i.startsWith(`${contextOf(f.path)}/domain/`) || i.startsWith('shared/domain/')))
          .map((i) => `${f.path} -> ${i}`),
      );
    expect(violations).toEqual([]);
  });

  it('application layer depends only on domain and shared ports', () => {
    const violations = files
      .filter((f) => CONTEXTS.includes(contextOf(f.path) as never) && layerOf(f.path) === 'application')
      .flatMap((f) => {
        const ctx = contextOf(f.path);
        return f.imports
          .filter(
            (i) =>
              i.startsWith('pkg:') ||
              !(
                i.startsWith(`${ctx}/domain/`) ||
                i.startsWith(`${ctx}/application/`) ||
                i.startsWith('shared/domain/') ||
                i.startsWith('shared/application/')
              ),
          )
          .map((i) => `${f.path} -> ${i}`);
      });
    expect(violations).toEqual([]);
  });

  it('bounded contexts do not import each other', () => {
    const violations = files
      .filter((f) => CONTEXTS.includes(contextOf(f.path) as never))
      .flatMap((f) =>
        f.imports
          .filter((i) => !i.startsWith('pkg:'))
          .filter((i) => contextOf(i) !== contextOf(f.path) && contextOf(i) !== 'shared')
          .map((i) => `${f.path} -> ${i}`),
      );
    expect(violations).toEqual([]);
  });

  it('HTTP controllers do not touch infrastructure or the database', () => {
    const violations = files
      .filter((f) => layerOf(f.path) === 'http')
      .flatMap((f) =>
        f.imports
          .filter((i) => i === 'pkg:pg' || i.includes('/infrastructure/') || i.includes('/domain/') && !i.startsWith('shared/domain/'))
          .map((i) => `${f.path} -> ${i}`),
      );
    expect(violations).toEqual([]);
  });

  it('repositories are interfaces in the domain, implemented in infrastructure', () => {
    for (const ctx of CONTEXTS) {
      const repoInterfaces = files.filter((f) => f.path.startsWith(`${ctx}/domain/`) && /repositor(y|ies)\.ts$/i.test(f.path));
      expect(repoInterfaces.length, ctx).toBeGreaterThan(0);
      for (const f of repoInterfaces) {
        const content = readFileSync(join(SRC, f.path), 'utf8');
        expect(content, f.path).not.toMatch(/\bclass\b/);
        expect(content, f.path).toMatch(/export interface \w+Repository/);
      }
      expect(files.some((f) => f.path.startsWith(`${ctx}/infrastructure/Pg`) && f.path.includes('Repository'))).toBe(true);
    }
  });
});
