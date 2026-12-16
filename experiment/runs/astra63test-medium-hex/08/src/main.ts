import { database, initialize } from "./infrastructure/database.js";
import { app } from "./app.js";
const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("PORT required");
const db = database();
await initialize(db);
const server = app(db).listen(port, () => console.log("Listening on", port));
function shutdown() {
  server.close(() => void db.end());
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
