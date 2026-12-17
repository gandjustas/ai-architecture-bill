// Описание правок запуска и заметок для шага NN. Usage: node startup.mjs NN fixes|notes
const [nn, what] = process.argv.slice(2);
const step = Number(nn);
const pathLines = [10, 10, 10, 13, 13, 13, 13, 13, 13, 15, 15][step];
const fixes = [
  `src/infrastructure/postgres/{cart,order,payment,product,user}-repository.ts - неверные относительные пути импорта ('../../../contexts/...', '../../../shared/...' из src/infrastructure/postgres выходили за пределы src; TS2307, на старте MODULE_NOT_FOUND) -> '../../contexts/...', '../../shared/...' (${pathLines} строк import, только пути)`,
];
if (step >= 2) {
  fixes.push(
    "src/composition.ts - убраны import и создание `new MarkOrderDelivered({orders, events})` и поле `markOrderDelivered` в deps контроллера заказов: файла src/contexts/orders/application/use-cases/mark-order-delivered.ts в исходниках нет (TS2307; без правки процесс падает при старте с MODULE_NOT_FOUND). Сам use case НЕ дописывался: маршрут POST /orders/:id/deliver остаётся и отвечает 500 (deps.markOrderDelivered === undefined)",
  );
}
const seedNote = step >= 4
  ? ` Seed (node dist/scripts/seed.js) применяет миграции, создаёт администратора${step >= 9 ? ' (регион a, SEED_ADMIN_REGION)' : ''} и падает на создании manager@shop.local с users_role_check (миграции допускают роли только customer/admin на всех шагах; недостающую роль в миграцию НЕ дописывали; ошибка seed ожидаема, лог NN.seed.log): ролей manager/support нет.`
  : ' Seed (node dist/scripts/seed.js) применяет миграции, создаёт администратора и демо-товары (ролей manager/support на этом шаге ещё нет в требованиях).';
const notes =
  `Запуск как в итоговой проверке: README предписывает docker compose + npm install + npm run migrate/seed + npm run dev/start; docker не использовался (PostgreSQL уже запущен), .env не создавался, переменные заданы в окружении (DATABASE_URL=postgres://postgres@127.0.0.1:54329/hs_qwen4local_medium_hex_${nn}, TOKEN_SECRET, PORT=${5640 + step}, SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD${step >= 9 ? '/SEED_ADMIN_REGION=a' : ''}). npm run build (tsc) заканчивается ошибками типов, но выдаёт dist (noEmitOnError не включён), запускается скомпилированный код: node dist/scripts/seed.js, затем node dist/main.js (ts-node с проверкой типов из npm run migrate/seed падает на ошибках типов).` +
  seedNote.replace('NN.seed.log', `${nn}.seed.log`) +
  (step === 0 ? ' После правки путей tsc проходит без ошибок.' : ' Остаток ошибок tsc после правок (' + [step === 1 ? 'TS2724 GatewayChargeResult в stub-payment-gateway.ts' : null, step >= 2 ? 'TS2345 в composition.ts (в deps нет markOrderDelivered), TS2307 type-only импорта в orders-controller.ts' : null, step === 2 ? 'TS2741 externalId в payment-repository.ts' : null, step >= 9 ? 'TS2304 MAX_REGION_LENGTH в users/domain/user.ts' : null].filter(Boolean).join('; ') + ') запуску не мешает и не правился.');
console.log(what === 'fixes' ? JSON.stringify(fixes) : notes);
