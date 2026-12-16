import { connect, initialize } from './db';
import { roles } from './access';

async function promote() {
  const role = roles.find(value => value === process.argv[2]);
  if (!role) throw new Error('Допустимые роли — ' + roles.join(', '));
  const email = process.argv[3]?.trim().toLowerCase();
  if (!email) throw new Error('Укажите email пользователя');
  const pool = connect();
  try {
    await initialize(pool);
    const result = await pool.query('UPDATE users SET role=$1 WHERE email=$2', [role, email]);
    if (!result.rowCount) throw new Error('Пользователь не найден');
    console.log('Назначена роль', role, email);
  } finally {
    await pool.end();
  }
}
promote().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
