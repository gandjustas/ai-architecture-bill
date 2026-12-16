import { Router } from 'express';
import { requireAuth, requireStaff } from '../../middleware/auth';
import { parseId } from '../../middleware/validate';
import { listPayments } from './service';


export const paymentsRouter = Router();

// Staff only: support and managers see payments, but refunds are not
// available through this API at all (they happen via order cancellation).
paymentsRouter.use(requireAuth, requireStaff);

paymentsRouter.get('/', async (req, res) => {
  const rawOrderId = req.query.orderId;
  const orderId = rawOrderId === undefined ? undefined : parseId(rawOrderId, 'orderId');
  const payments = await listPayments(req.user!, orderId);
  res.status(200).json(payments);
});
