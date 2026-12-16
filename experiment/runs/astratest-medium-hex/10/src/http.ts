import express, { ErrorRequestHandler, RequestHandler } from 'express'
import type { Users } from './users/application'
import type { Catalog } from './catalog/application'
import type { Orders } from './orders/application'
import { Failure } from './shared/domain'
import { paymentChoice } from './payments/application'
import type { PaymentHistory } from './payments/history'

export function http(users: Users, catalog: Catalog, orders: Orders, payments: PaymentHistory) {
  const app = express()
  app.use(express.json({limit:'16kb'}))
  const auth: RequestHandler = async (req, res, next) => {
    res.locals.actor = await users.authenticate(/^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') ?? '')?.[1])
    next()
  }
  app.post('/auth/register', async (req,res) => {
    res.status(201).json(await users.register(req.body?.email, req.body?.password, req.body?.region))
  })
  app.post('/auth/login', async (req,res) => {
    res.json(await users.login(req.body?.email, req.body?.password))
  })
  app.get('/products', async (_req,res) => { res.json(await catalog.list()) })
  app.post('/products', auth, async (req,res) => {
    res.status(201).json(await catalog.create(res.locals.actor, req.body?.name, req.body?.priceKopecks, req.body?.stock, req.body?.currency))
  })
  app.get('/cart', auth, async (_req,res) => { res.json(await orders.cart(res.locals.actor)) })
  app.put('/cart/items/:id', auth, async (req,res) => {
    await orders.setQuantity(res.locals.actor, req.params.id, req.body?.quantity)
    res.sendStatus(204)
  })
  app.post('/orders', auth, async (req,res) => { res.status(201).json(await orders.checkout(res.locals.actor, req.body?.deliveryAddress, req.body?.promoCode)) })
  app.get('/orders', auth, async (_req,res) => { res.json(await orders.list(res.locals.actor)) })
  app.get('/payments', auth, async (_req,res) => { res.json(await payments.list(res.locals.actor)) })
  app.post('/orders/:id/pay', auth, async (req,res) => {
    const choice = paymentChoice(req.body?.method, req.body?.cardToken, req.body?.approvalToken)
    res.json(await orders.pay(res.locals.actor, req.params.id, choice, req.body?.amountKopecks))
  })
  app.post('/orders/:id/cancel', auth, async (req,res) => {
    res.json(await orders.cancel(res.locals.actor, req.params.id, req.body?.reason))
  })
  app.post('/orders/:id/refunds', auth, async (req,res) => {
    res.status(201).json(await orders.returnItems(res.locals.actor,req.params.id,req.body?.items,req.body?.reason))
  })
  app.post('/orders/:id/start-assembly', auth, async (req,res) => {
    res.json(await orders.startAssembly(res.locals.actor, req.params.id))
  })
  app.post('/orders/:id/deliver', auth, async (req,res) => {
    res.json(await orders.deliver(res.locals.actor, req.params.id))
  })
  const errors: ErrorRequestHandler = (err,_req,res,_next) => {
    if (err instanceof Failure) {
      const status = {invalid:400, unauthorized:401, forbidden:403, missing:404, conflict:409, declined:402}
      res.status(status[err.code]).json({error:err.message})
    } else if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      res.status(err.status).json({error:'Invalid request body'})
    } else {
      console.error(err)
      res.status(500).json({error:'Internal error'})
    }
  }
  app.use(errors)
  return app
}
