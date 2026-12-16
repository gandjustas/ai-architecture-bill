import { app, initDb } from './app';

const port = Number(process.env.PORT) || 4204;

initDb().then(() => {
  app.listen(port, () => console.log(`Listening on http://localhost:${port}`));
});
