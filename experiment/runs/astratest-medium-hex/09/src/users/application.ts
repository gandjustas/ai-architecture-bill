import { Failure, stringField, regionName } from '../shared/domain'

export type Role = 'buyer' | 'admin' | 'manager' | 'support'
export interface Actor { id: string; role: Role; region: string | null }
export interface User extends Actor { email: string }
export interface UserRepository {
  register(email: string, passwordHash: string, region: string): Promise<User | undefined>
  find(email: string): Promise<(User & {passwordHash: string}) | undefined>
  saveSession(id: string, digest: string): Promise<void>
  bySession(digest: string): Promise<User | undefined>
  setRole(email: string, role: Role, region?: string): Promise<boolean>
}
export interface Credentials {
  hash(password: string): Promise<string>
  verify(password: string, hash: string): Promise<boolean>
  token(): string
  digest(token: string): string
}
export function normalizeEmail(value: unknown) {
  const email = stringField(value, 'email', 254).trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Failure('invalid','Invalid email')
  return email
}
export class Users {
  constructor(private repo: UserRepository, private credentials: Credentials) {}
  async register(address: unknown, secret: unknown, location: unknown) {
    const email = normalizeEmail(address)
    const region = regionName(location)
    const password = stringField(secret, 'password')
    if (password.length < 8) throw new Failure('invalid','Password must contain at least 8 characters')
    const user = await this.repo.register(email, await this.credentials.hash(password), region)
    if (!user) throw new Failure('conflict','Email already registered')
    return user
  }
  async login(address: unknown, secret: unknown) {
    const user = await this.repo.find(normalizeEmail(address))
    const password = stringField(secret, 'password')
    if (!user || !await this.credentials.verify(password, user.passwordHash))
      throw new Failure('unauthorized','Invalid credentials')
    const token = this.credentials.token()
    await this.repo.saveSession(user.id, this.credentials.digest(token))
    return { token }
  }
  async authenticate(token?: string) {
    const user = token && await this.repo.bySession(this.credentials.digest(token))
    if (!user) throw new Failure('unauthorized','Authentication required')
    return user
  }
}
