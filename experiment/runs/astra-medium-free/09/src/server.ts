import express, { ErrorRequestHandler } from 'express';
import { auth } from './auth';
import { HttpError } from './errors';
import { shop } from './shop';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use('/api/auth', auth);
app.use('/api', shop);
app.use((_req, res) => { res.status(404).json({ error: 'Маршрут не найден' }); });

const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
  } else if (err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: 'Некорректное тело запроса' });
  } else {
    console.error(err);
    res.status(500).json({ error: 'Внутренняя ошибка сервиса' });
  }
};
app.use(handleError);
app.listen(Number(process.env.PORT ?? 3000));
