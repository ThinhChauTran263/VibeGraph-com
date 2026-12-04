import {
  AuthorizationResult,
  BillingClient,
  ChargeItem,
  StripeBillingClient,
} from './gateway';

export interface HttpRouter {
  post(path: string, handler: (req: { body: ChargeItem[] }) => AuthorizationResult[]): void;
  delete(path: string, handler: (req: { params: { id: string } }) => boolean): void;
}

export class OrderBillingController {
  constructor(private readonly client: BillingClient = new StripeBillingClient()) {}

  checkoutBatch(items: ChargeItem[]): AuthorizationResult[] {
    this.ensureNonEmpty(items);
    return items.map((item) => this.client.authorize(item));
  }

  revokeOrder(authId: string): boolean {
    return this.client.voidAuthorization(authId);
  }

  private ensureNonEmpty(items: ChargeItem[]): void {
    if (!items.length) {
      throw new Error('Cannot checkout an empty item list');
    }
  }
}

export function registerBillingRoutes(app: HttpRouter, controller: OrderBillingController): void {
  app.post('/api/ts/checkout', (req) => controller.checkoutBatch(req.body));
  app.delete('/api/ts/checkout/:id', (req) => controller.revokeOrder(req.params.id));
}
