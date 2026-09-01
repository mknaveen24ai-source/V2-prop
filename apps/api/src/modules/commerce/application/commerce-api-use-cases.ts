import { decimalFromString } from "@propfirm/shared/decimal";
import { phaseTargets } from "../../challenges/domain/index.js";
import type { ChallengeRuleSnapshotProvider, CommerceReadPort } from "./ports.js";
import type { CreateChallengeOrderUseCase } from "./create-challenge-order.js";

function percent(value: string): string {
  return decimalFromString(value).toFixed(8);
}

export class CommerceApiUseCases {
  constructor(
    private readonly reads: CommerceReadPort,
    private readonly createOrder: CreateChallengeOrderUseCase,
    private readonly rules: ChallengeRuleSnapshotProvider,
  ) {}

  async listProducts() {
    const [products, snapshot] = await Promise.all([
      this.reads.listProducts(),
      this.rules.current(),
    ]);
    return Object.freeze(
      products.map((product) => this.productResponse(product, snapshot.ruleSnapshot)),
    );
  }

  async getProduct(productId: string) {
    const [product, snapshot] = await Promise.all([
      this.reads.getProduct(productId),
      this.rules.current(),
    ]);
    return this.productResponse(product, snapshot.ruleSnapshot);
  }

  private productResponse(
    product: Awaited<ReturnType<CommerceReadPort["getProduct"]>>,
    rules: Awaited<ReturnType<ChallengeRuleSnapshotProvider["current"]>>["ruleSnapshot"],
  ) {
    return Object.freeze({
      id: product.id,
      model: product.challengeType,
      productVersion: product.productVersion,
      accountSize: product.accountSize,
      basePrice: product.basePrice,
      currency: product.currency,
      dailyLossPercent: rules["dailyLossPercent"],
      maxDrawdownPercent: rules["maxDrawdownPercent"],
      phaseDurationDays: 30,
      phases: Object.freeze(
        phaseTargets(product.challengeType).map((target, index) =>
          Object.freeze({ phase: index + 1, profitTargetPercent: percent(target) }),
        ),
      ),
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
    return this.createOrder.execute(input);
  }

  listOrders(input: Parameters<CommerceReadPort["listOrders"]>[0]) {
    return this.reads.listOrders(input);
  }

  getOrder(userId: string, orderId: string) {
    return this.reads.getOrder(userId, orderId);
  }
}
