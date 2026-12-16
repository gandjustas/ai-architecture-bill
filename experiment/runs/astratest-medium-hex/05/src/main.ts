import { Pool } from 'pg'
import { createApp } from './app'
async function main() {
  const pool = new Pool({connectionString:process.env.DATABASE_URL})
  try {
    const app = await createApp(pool)
    const port = Number(process.env.PORT ?? 3000)
    const server = app.listen(port, () => console.log('Listening on port', port))
    server.on('error', async error => { console.error(error); process.exitCode = 1; await pool.end() })
    const close = () => server.close(() => { void pool.end() })
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
  } catch (error) {
    await pool.end()
    throw error
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
