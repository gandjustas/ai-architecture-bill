import { connect, initialize } from './db';

async function promote() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error('Укажите email пользователя');
  const pool = connect();
  try {
    await initialize(pool);
    const result = await pool.query("UPDATE users SET role='admin' WHERE email=$1", [email]);
    if (!result.rowCount) throw new Error('Пользователь не найден');
    console.log('Выданы права администратора', email);
  } finally {
    await pool.end();
  }
}
promote().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
