/**
 * Архитектурные правила, проверяемые автоматически: `npm run arch:check`.
 *
 * Слои внутри контекста:  domain <- application <- infrastructure / interface
 * Контексты: users, catalog, orders, payments, notifications. Друг с другом общаются только через
 * опубликованные интерфейсы (<context>/api) и контракты событий (<context>/contracts).
 */
const CONTEXTS = '(users|catalog|orders|payments|notifications)';
const EXTERNAL = ['npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-no-pkg', 'npm-unknown', 'core'];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'domain-has-no-external-deps',
      comment: 'Домен не зависит от фреймворков, драйверов БД, библиотек и встроенных модулей Node.js',
      severity: 'error',
      from: { path: '^src/[^/]+/domain/' },
      to: { dependencyTypes: EXTERNAL },
    },
    {
      name: 'domain-depends-only-on-domain',
      comment: 'Домен контекста видит только собственный домен и общее ядро (shared/domain)',
      severity: 'error',
      from: { path: '^src/([^/]+)/domain/' },
      to: { path: '^src/', pathNot: ['^src/$1/domain/', '^src/shared/domain/'] },
    },
    {
      name: 'application-has-no-external-deps',
      comment: 'Use cases не зависят от Express, PostgreSQL и других библиотек',
      severity: 'error',
      from: { path: '^src/[^/]+/application/' },
      to: { dependencyTypes: EXTERNAL },
    },
    {
      name: 'application-does-not-see-adapters',
      comment: 'Use cases не знают об адаптерах (infrastructure, interface, platform)',
      severity: 'error',
      from: { path: '^src/([^/]+)/application/' },
      to: {
        path: '^src/',
        pathNot: ['^src/$1/(domain|application|api|contracts)/', '^src/shared/(domain|application)/'],
      },
    },
    {
      name: 'contexts-are-isolated',
      comment: 'Контекст обращается к другому только через его api/ или contracts/',
      severity: 'error',
      from: { path: `^src/${CONTEXTS}/` },
      to: {
        path: `^src/${CONTEXTS}/`,
        pathNot: ['^src/$1/', `^src/${CONTEXTS}/(api|contracts)/`],
      },
    },
    {
      name: 'controllers-do-not-touch-db',
      comment: 'HTTP-контроллеры работают только через use cases',
      severity: 'error',
      from: { path: '^src/[^/]+/interface/' },
      to: { path: ['^src/platform/db/', '^src/[^/]+/infrastructure/', 'Repository\\.ts$', 'node_modules/pg/'] },
    },
    {
      name: 'shared-kernel-is-independent',
      comment: 'Общее ядро не зависит от контекстов и платформы',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: [`^src/${CONTEXTS}/`, '^src/platform/'] },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};
