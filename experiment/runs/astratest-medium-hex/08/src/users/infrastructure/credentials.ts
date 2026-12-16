import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import type { Credentials } from '../application'
const derive = promisify(scrypt)
export class NodeCredentials implements Credentials {
  async hash(password: string) {
    const salt = randomBytes(16).toString('hex')
    const key = await derive(password, salt, 64) as Buffer
    return salt + '.' + key.toString('hex')
  }
  async verify(password: string, hash: string) {
    const [salt, key] = hash.split('.')
    return timingSafeEqual(Buffer.from(key,'hex'), await derive(password, salt, 64) as Buffer)
  }
  token() { return randomBytes(32).toString('hex') }
  digest(token: string) { return createHash('sha256').update(token).digest('hex') }
}
