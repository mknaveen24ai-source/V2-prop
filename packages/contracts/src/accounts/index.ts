import type {
  AccountId,
  UserId,
  AccountStatus,
  MonetaryAmount,
  ISODateString,
} from "@propfirm/shared";

export interface TradingAccountDto {
  readonly id: AccountId;
  readonly userId: UserId;
  readonly accountNumber: string;
  readonly status: AccountStatus;
  readonly startingBalance: MonetaryAmount;
  readonly currentBalance: MonetaryAmount;
  readonly currentEquity: MonetaryAmount;
  readonly leverage: number;
  readonly currency: string;
  readonly createdAt: ISODateString;
}

export interface CreateAccountRequestDto {
  readonly challengeId: string;
  readonly platform: "MT5";
}
