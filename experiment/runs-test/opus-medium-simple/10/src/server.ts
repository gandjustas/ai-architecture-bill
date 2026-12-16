import { app, initDb } from "./app";

const port = Number(process.env.PORT) || 3000;

initDb().then(() => {
  app.listen(port, () => console.log(`listening on ${port}`));
});
