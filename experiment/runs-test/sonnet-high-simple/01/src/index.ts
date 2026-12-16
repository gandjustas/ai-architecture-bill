import { app } from "./app";
import { initDb } from "./db";

const port = Number(process.env.PORT) || 4210;

initDb().then(() => {
  app.listen(port, () => console.log(`listening on ${port}`));
});
