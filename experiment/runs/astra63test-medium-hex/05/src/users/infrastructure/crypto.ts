import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Credentials } from "../ports.js";
const derive = promisify(scrypt);
export class NodeCredentials implements Credentials {
  token() {
    return randomBytes(32).toString("hex");
  }
  digest(token: string) {
    return createHash("sha256").update(token).digest("hex");
  }
  async hash(password: string) {
    const salt = this.token();
    return (
      salt +
      ":" +
      ((await derive(password, salt, 64)) as Buffer).toString("hex")
    );
  }
  async verify(password: string, hash: string) {
    const [salt, key] = hash.split(":");
    return timingSafeEqual(
      (await derive(password, salt, 64)) as Buffer,
      Buffer.from(key, "hex"),
    );
  }
}
