/**
 * Проверка архитектурных границ по импортам (запуск: npm run check:arch).
 *  1. domain/ и application/ не импортируют внешние пакеты и infrastructure/.
 *  2. domain/ и application/ используют из shared только shared/kernel.
 *  3. Один контекст импортирует другой только через public-api / public-events.
 *  4. HTTP-роутеры (infrastructure/http) не импортируют Pg*-классы и pg.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SRC = resolve(__dirname, '..', 'src');
const CONTEXTS = ['users', 'catalog', 'orders', 'payments', 'notifications'];
const PUBLIC_FILES = ['public-api', 'public-events'];

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : full.endsWith('.ts') ? [full] : [];
  });
}

const violations: string[] = [];

for (const file of listFiles(SRC)) {
  const rel = relative(SRC, file).split(sep);
  const [area, layer] = rel;
  const context = CONTEXTS.includes(area as string) ? (area as string) : null;
  const source = readFileSync(file, 'utf8');

  for (const match of source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)) {
    const spec = match[1] as string;
    const fail = (reason: string): number => violations.push(`${relative(SRC, file)}: "${spec}" - ${reason}`);
    const isRelative = spec.startsWith('.');
    const pure = layer === 'domain' || layer === 'application';

    if (context && pure && !isRelative) fail('domain/application must not import external packages');
    if (!isRelative) continue;

    const target = relative(SRC, resolve(file, '..', spec)).split(sep);
    const [targetArea, targetSecond] = target;

    if (context && pure && target.includes('infrastructure')) fail('domain/application must not depend on infrastructure');
    if (context && pure && targetArea === 'shared' && targetSecond !== 'kernel') fail('only shared/kernel is allowed here');
    if (context && targetArea && CONTEXTS.includes(targetArea) && targetArea !== context) {
      if (!PUBLIC_FILES.includes(target[1] as string) || target.length !== 2) {
        fail(`cross-context import must go through ${PUBLIC_FILES.join(' or ')}`);
      }
    }
    if (rel.includes('http') && /Pg[A-Za-z]*Repository|PgDatabase/.test(spec)) fail('controllers must not access the database');
  }
  if (rel.includes('http') && context && /from\s+['"]pg['"]/.test(source)) {
    violations.push(`${relative(SRC, file)}: controllers must not import pg`);
  }
}

if (violations.length > 0) {
  console.error(`Architecture violations (${violations.length}):\n- ${violations.join('\n- ')}`);
  process.exit(1);
}
console.log('Architecture check passed');
