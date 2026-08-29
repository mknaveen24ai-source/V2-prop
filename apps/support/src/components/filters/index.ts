/**
 * @apps/support - Support Filters Component Contracts
 */

export interface SupportFilterConfig {
  readonly priorities?: readonly string[];
  readonly tags?: readonly string[];
  readonly unassignedOnly?: boolean;
}
