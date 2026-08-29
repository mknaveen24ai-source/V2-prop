import type { UserId, AccountId } from "@propfirm/shared";

export interface TestUserFixture {
  readonly id: UserId;
  readonly email: string;
}

export interface TestAccountFixture {
  readonly id: AccountId;
  readonly userId: UserId;
  readonly startingBalance: string;
}
