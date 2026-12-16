import { readFileSync, writeFileSync } from 'node:fs';
const step = process.argv[2];
const f = `${step}/src/src/composition/container.ts`;
let lines = readFileSync(f, 'utf8').split('\n');
const decl = lines.findIndex(l => l.includes('const orderRepository = new PostgresOrderRepository(pool);'));
const use = lines.findIndex(l => l.includes('new OrderGatewayAdapter(orderRepository)'));
if (decl > use && use >= 0) {
  const [d] = lines.splice(decl, 1); lines.splice(use, 0, d);
  writeFileSync(f, lines.join('\n'));
  const fx = JSON.parse(readFileSync(`${step}/fixes.json`, 'utf8'));
  fx.push("src/composition/container.ts: orderRepository used (new OrderGatewayAdapter(orderRepository)) before its const declaration (TDZ ReferenceError at start) -> moved `const orderRepository = new PostgresOrderRepository(pool)` above that line");
  writeFileSync(`${step}/fixes.json`, JSON.stringify(fx, null, 1));
  console.log(step, 'tdz fixed', fx.length);
} else console.log(step, 'no tdz');
