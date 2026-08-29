/**
 * @apps/support - Customer Context Component Contracts
 */

export interface CustomerContextData {
  readonly userId: string;
  readonly email: string;
  readonly activeAccountsCount: number;
  readonly kycStatus: string;
}
