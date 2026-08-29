import type {
  PayoutId,
  UserId,
  AccountId,
  MonetaryAmount,
  ISODateString,
} from "@propfirm/shared";

export type PayoutStatus =
  "REQUESTED" | "REVIEWING" | "APPROVED" | "PROCESSING" | "PAID" | "REJECTED";

export interface RequestPayoutDto {
  readonly accountId: AccountId;
  readonly amount: string;
  readonly payoutMethod: "CRYPTO" | "BANK_WIRE" | "DEEL";
  readonly payoutDestination: string;
}

export interface PayoutDto {
  readonly id: PayoutId;
  readonly userId: UserId;
  readonly accountId: AccountId;
  readonly amount: MonetaryAmount;
  readonly status: PayoutStatus;
  readonly payoutMethod: string;
  readonly requestedAt: ISODateString;
  readonly processedAt?: ISODateString;
}
