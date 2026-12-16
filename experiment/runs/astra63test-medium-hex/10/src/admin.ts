import { database, initialize } from "./infrastructure/database.js";
import { userService } from "./app.js";
const role = process.argv[2];
if (role !== "admin" && role !== "manager" && role !== "support")
  throw Error("Expected admin, manager or support");
const prefix = role === "admin" ? "ADMIN" : "STAFF";
const db = database();
try {
  await initialize(db);
  console.log(
    await userService(db).register(
      process.env[prefix + "_EMAIL"],
      process.env[prefix + "_PASSWORD"],
      role,
      process.env[prefix + "_REGION"],
    ),
  );
} finally {
  await db.end();
}
