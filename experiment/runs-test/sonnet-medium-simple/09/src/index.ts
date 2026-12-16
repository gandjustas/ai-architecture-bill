import { createApp, initDb } from "./app";

initDb().then(() => {
  const port = Number(process.env.PORT) || 4207;
  createApp().listen(port, () => console.log(`Listening on ${port}`));
});
