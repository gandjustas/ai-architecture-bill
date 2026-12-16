import { Pool } from 'pg'
import { initialize, transaction } from './infrastructure/db'
import { PgOrders } from './orders/infrastructure/postgres'
import { Orders, OrderWork } from './orders/application'
import { Catalog } from './catalog/application'
import { PgCatalog } from './catalog/infrastructure/postgres'
import { Users } from './users/application'
import { PgUsers } from './users/infrastructure/postgres'
import { NodeCredentials } from './users/infrastructure/credentials'
import { Payments } from './payments/application'
import { StubCardGateway } from './payments/infrastructure/stub'
import { PayPalGateway, StubPayPalApi } from './payments/infrastructure/paypal'
import { http } from './http'

export async function createApp(pool: Pool) {
  await initialize(pool)
  const work: OrderWork = {
    run: action => transaction(pool, db => action(new PgOrders(db), new PgCatalog(db)))
  }
  return http(
    new Users(new PgUsers(pool), new NodeCredentials()),
    new Catalog(new PgCatalog(pool)),
    new Orders(work, new Payments({
      card: new StubCardGateway(),
      paypal: new PayPalGateway(new StubPayPalApi())
    }))
  )
}
