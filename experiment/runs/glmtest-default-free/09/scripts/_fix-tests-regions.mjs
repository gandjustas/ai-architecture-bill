import { readFileSync, writeFileSync } from 'fs';

function patch(path, anchor, replacement, { optional = false } = {}) {
  let src = readFileSync(path, 'utf8');
  if (!src.includes(anchor)) {
    if (optional) { console.log('skip (not found): ' + path); return; }
    console.error('ANCHOR NOT FOUND in ' + path + ':\n' + anchor.slice(0, 200));
    process.exit(1);
  }
  src = src.replace(anchor, replacement);
  writeFileSync(path, src);
  console.log('patched ' + path);
}

// auth.test: registrations get a region
patch('tests/auth.test.ts',
`.send({ email: uniqueEmail('reg'), password: 'secret123' });`,
`.send({ email: uniqueEmail('reg'), password: 'secret123', region: 'moscow' });`);

patch('tests/auth.test.ts',
`.send({ email: uniqueEmail('admin'), password: 'secret123', role: 'admin' });`,
`.send({ email: uniqueEmail('admin'), password: 'secret123', role: 'admin', region: 'moscow' });`);

patch('tests/auth.test.ts',
`    await request(app).post('/api/auth/register').send({ email, password: 'secret123' });
    const res = await request(app).post('/api/auth/register').send({ email, password: 'other123' });`,
`    await request(app).post('/api/auth/register').send({ email, password: 'secret123', region: 'moscow' });
    const res = await request(app).post('/api/auth/register').send({ email, password: 'other123', region: 'moscow' });`);

patch('tests/auth.test.ts',
`      { email: uniqueEmail('badrole'), password: 'secret123', role: 'superuser' },`,
`      { email: uniqueEmail('badrole'), password: 'secret123', role: 'superuser', region: 'moscow' },
      { email: uniqueEmail('noregion'), password: 'secret123' },`);

// orders.test: raw checkout calls get a delivery address
patch('tests/orders.test.ts',
`    const res = await request(app).post('/api/orders').set('Authorization', \`Bearer \${customer.token}\`);`,
`    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', \`Bearer \${customer.token}\`)
      .send({ deliveryAddress: MOSCOW_ADDRESS });`,
{ optional: true });

patch('tests/orders.test.ts',
`    const [aliceRes, bobRes] = await Promise.all([
      request(app).post('/api/orders').set('Authorization', \`Bearer \${alice.token}\`),
      request(app).post('/api/orders').set('Authorization', \`Bearer \${bob.token}\`),
    ]);`,
`    const [aliceRes, bobRes] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', \`Bearer \${alice.token}\`)
        .send({ deliveryAddress: MOSCOW_ADDRESS }),
      request(app)
        .post('/api/orders')
        .set('Authorization', \`Bearer \${bob.token}\`)
        .send({ deliveryAddress: MOSCOW_ADDRESS }),
    ]);`);

patch('tests/orders.test.ts',
`import {
  addToCart,
  app,
  cancel,`,
`import {
  addToCart,
  app,
  cancel,
  MOSCOW_ADDRESS,`);

patch('tests/orders.test.ts',
`  registerUser,
  uniqueEmail,
} from './helpers';`,
`  registerUser,
  uniqueEmail,
} from './helpers';`);

// currency.test: raw checkout call
patch('tests/currency.test.ts',
`    const res = await request(app).post('/api/orders').set('Authorization', \`Bearer \${customer.token}\`);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('different currencies');`,
`    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', \`Bearer \${customer.token}\`)
      .send({ deliveryAddress: MOSCOW_ADDRESS });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('different currencies');`);

patch('tests/currency.test.ts',
`import {
  addToCart,
  cancel,`,
`import {
  addToCart,
  cancel,
  MOSCOW_ADDRESS,`);

// discount.test: the unknown-promo request needs an address too
patch('tests/discount.test.ts',
`      .send({ promoCode: 'GIMME5' });`,
`      .send({ promoCode: 'GIMME5', deliveryAddress: MOSCOW_ADDRESS });`);

patch('tests/discount.test.ts',
`import {
  addToCart,
  app,
  cancel,`,
`import {
  addToCart,
  app,
  cancel,
  MOSCOW_ADDRESS,`);
