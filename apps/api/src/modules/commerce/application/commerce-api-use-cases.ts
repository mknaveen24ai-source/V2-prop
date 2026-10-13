import { weeklyProduct } from "@propfirm/shared/challenge-products";
import type { ChallengeRuleSnapshotProvider, CommerceReadPort } from "./ports.js";
import type { CreateChallengeOrderUseCase } from "./create-challenge-order.js";

export class CommerceApiUseCases {
  constructor(
    private readonly reads: CommerceReadPort,
    private readonly createOrder: CreateChallengeOrderUseCase,
    private readonly rules: ChallengeRuleSnapshotProvider,
  ) {}

  async listProducts() {
    const products = await this.reads.listProducts();
    return Object.freeze(
      await Promise.all(
        products.map(async (product) =>
          this.productResponse(product, (await this.rules.current(product.id)).ruleSnapshot),
        ),
      ),
    );
  }

  async getProduct(productId: string) {
    const [product, snapshot] = await Promise.all([
      this.reads.getProduct(productId),
      this.rules.current(productId),
    ]);
    return this.productResponse(product, snapshot.ruleSnapshot);
  }

  private productResponse(
    product: Awaited<ReturnType<CommerceReadPort["getProduct"]>>,
    rules: Awaited<ReturnType<ChallengeRuleSnapshotProvider["current"]>>["ruleSnapshot"],
  ) {
    return Object.freeze({
      id: product.id,
      model: product.modelId,
      modelId: product.modelId,
      modelNumber: product.modelNumber,
      modelName: product.modelName,
      structuralType: product.challengeType,
      stepCount: rules["stepCount"],
      productVersion: product.productVersion,
      accountSize: product.accountSize,
      basePrice: product.basePrice,
      billingFrequency: "WEEKLY",
      fundedUnlockFee: weeklyProduct(product.accountSize).unlockFee,
      currency: product.currency,
      inventory: product.inventory,
      dailyLossPercent: rules["dailyLossPercent"],
      overallLossPercent: rules["overallLossPercent"],
      consistencyPercent: rules["consistencyPercent"],
      durationDays: rules["durationDays"],
      journeyMinimumTradingDays: rules["journeyMinimumTradingDays"],
      qualification: rules["qualification"],
      permissions: rules["permissions"],
      news: rules["news"],
      phases: rules["phases"],
      activeRuleVersion: rules["ruleVersion"],
      active: true,
    });
  }

  validateCoupon(input: Parameters<CommerceReadPort["validateCoupon"]>[0]) {
    return this.reads.validateCoupon(input);
  }

  validateAffiliate(input: Parameters<CommerceReadPort["validateAffiliate"]>[0]) {
    return this.reads.validateAffiliate(input);
  }

  createChallengeOrder(input: Parameters<CreateChallengeOrderUseCase["execute"]>[0]) {
    void this.createOrder;
    void input;
    return Promise.reject(new Error("WEEKLY_SUBSCRIPTION_PURCHASE_REQUIRED"));
  }

  listOrders(input: Parameters<CommerceReadPort["listOrders"]>[0]) {
    return this.reads.listOrders(input);
  }

  getOrder(userId: string, orderId: string) {
    return this.reads.getOrder(userId, orderId);
  }
}
