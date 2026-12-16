import { database, initialize } from "./infrastructure/database.js";
import { userService } from "./app.js";
const db = database();
try {
  await initialize(db);
  console.log(
    await userService(db).register(
      process.env.ADMIN_EMAIL,
      process.env.ADMIN_PASSWORD,
      "admin",
    ),
  );
} finally {
  await db.end();
}
