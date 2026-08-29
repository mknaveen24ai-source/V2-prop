/**
 * @propfirm/shared - Validation Contracts & Helpers
 */

export interface ValidationResult<T> {
  readonly success: boolean;
  readonly data?: T;
  readonly errors?: readonly ValidationErrorDetail[];
}

export interface ValidationErrorDetail {
  readonly field: string;
  readonly message: string;
  readonly code: string;
}

export type SchemaValidator<T> = (input: unknown) => ValidationResult<T>;
