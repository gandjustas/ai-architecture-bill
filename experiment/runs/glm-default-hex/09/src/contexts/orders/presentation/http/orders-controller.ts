import { Request, Response } from 'express';
import { currentActor } from '../../../../shared/presentation/http/auth';
import { ValidationError } from '../../../../shared/domain/errors';
import {
  intQuery,
  optionalString,
  optionalUuidQuery,
  requireString,
  requireUuidParam,
} from '../../../../shared/presentation/http/validate';
import { CancelOrder, DeliverOrder, GetOrder, ListOrders, PlaceOrder, StartPacking } from '../../application/use-cases/ordering';

export class OrdersController {
  constructor(
    private readonly placeOrder: PlaceOrder,
    private readonly cancelOrder: CancelOrder,
    private readonly getOrder: GetOrder,
    private readonly listOrders: ListOrders,
    private readonly deliverOrder: DeliverOrder,
    private readonly packing: StartPacking,
  ) {}

  place = async (req: Request, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const deliveryAddress = body.deliveryAddress;
    if (typeof deliveryAddress !== 'object' || deliveryAddress === null || Array.isArray(deliveryAddress)) {
      throw new ValidationError('Field "deliveryAddress" must be an object');
    }
    const addressBody = deliveryAddress as Record<string, unknown>;
    const order = await this.placeOrder.execute(currentActor(req), {
      promoCode: optionalString(body, 'promoCode', { max: 50 }),
      deliveryAddress: {
        region: requireString(addressBody, 'region', { min: 2, max: 100 }),
        details: requireString(addressBody, 'details', { min: 1, max: 500 }),
      },
    });
    res.status(201).json(order);
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const orders = await this.listOrders.execute(currentActor(req), {
      limit: intQuery(req, 'limit', { fallback: 20, min: 1, max: 100 }),
      offset: intQuery(req, 'offset', { fallback: 0, min: 0, max: 1_000_000 }),
      userId: optionalUuidQuery(req, 'userId'),
    });
    res.status(200).json(orders);
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const order = await this.getOrder.execute(currentActor(req), requireUuidParam(req, 'id'));
    res.status(200).json(order);
  };

  cancel = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as Record<string, unknown>;
    const order = await this.cancelOrder.execute(
      currentActor(req),
      requireUuidParam(req, 'id'),
      requireString(body, 'reason', { min: 1, max: 500 }),
    );
    res.status(200).json(order);
  };

  /** Staff (admin/manager) starts packing; afterwards the order cannot be canceled. */
  startPacking = async (req: Request, res: Response): Promise<void> => {
    const order = await this.packing.execute(currentActor(req), requireUuidParam(req, 'id'));
    res.status(200).json(order);
  };

  deliver = async (req: Request, res: Response): Promise<void> => {
    const order = await this.deliverOrder.execute(currentActor(req), requireUuidParam(req, 'id'));
    res.status(200).json(order);
  };
}
