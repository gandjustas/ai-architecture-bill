import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router, RequestHandler } from 'express';
import { db } from './db';
import { HttpError } from './errors';
import { regionName } from './regions';

const derive = promisify(scrypt);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export const auth = Router();

function credentials(body: any) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'Укажите email и пароль длиной от 8 до 128 символов');
  }
  return { email, password };
}

auth.post('/register', async (req, res) => {
  const { email, password } = credentials(req.body);
  const region = regionName(req.body?.region);
  const salt = randomBytes(16).toString('hex');
  const hash = (await derive(password, salt, 64)) as Buffer;
  const result = await db.query(
    'INSERT INTO users(email,password_hash,region) VALUES ($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id,email,role,region',
    [email, salt + ':' + hash.toString('hex'), region]
  );
  if (!result.rowCount) throw new HttpError(409, 'Email уже зарегистрирован');
  res.status(201).json(result.rows[0]);
});

auth.post('/login', async (req, res) => {
  const { email, password } = credentials(req.body);
  const { rows: [user] } = await db.query('SELECT * FROM users WHERE email=$1', [email]);
  const [salt, stored] = (user?.password_hash ?? '0:').split(':');
  const key = await derive(password, salt, 64) as Buffer;
  if (!user || !timingSafeEqual(key, Buffer.from(stored, 'hex'))) {
    throw new HttpError(401, 'Неверный email или пароль');
  }
  const token = randomBytes(32).toString('hex');
  await db.query("INSERT INTO sessions VALUES ($1,$2,now()+interval '24 hours')", [digest(token), user.id]);
  res.set('Cache-Control', 'no-store').json({ token, role: user.role, region: user.region });
});

export const authenticate: RequestHandler = async (req, res, next) => {
  const token = /^Bearer ([0-9a-f]{64})$/i.exec(req.get('Authorization') ?? '')?.[1];
  if (!token) throw new HttpError(401, 'Требуется Bearer-токен');
  const { rows: [user] } = await db.query(
    'SELECT u.id,u.role,u.region FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.digest=$1 AND s.expires_at>now()',
    [digest(token)]
  );
  if (!user) throw new HttpError(401, 'Недействительный токен');
  res.locals.user = user;
  next();
};
