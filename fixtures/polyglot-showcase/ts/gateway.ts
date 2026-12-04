export interface ChargeItem {
  sku: string;
  cents: number;
}

export interface AuthorizationResult {
  authId: string;
  approved: boolean;
  totalCents: number;
}

export interface BillingClient {
  authorize(item: ChargeItem): AuthorizationResult;
  voidAuthorization(authId: string): boolean;
}

export class StripeBillingClient implements BillingClient {
  authorize(item: ChargeItem): AuthorizationResult {
    if (item.cents <= 0) {
      throw new Error(`Invalid charge amount for ${item.sku}: ${item.cents}`);
    }
    const surcharge = this.calculatePlatformFee(item.cents);
    return {
      authId: `auth_${item.sku}`,
      approved: true,
      totalCents: item.cents + surcharge,
    };
  }

  voidAuthorization(authId: string): boolean {
    return authId.startsWith('auth_');
  }

  private calculatePlatformFee(cents: number): number {
    return Math.round(cents * 0.025);
  }
}
