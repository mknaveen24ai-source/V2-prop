import { ApiClientError } from "./api-client";

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function formString(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function requestErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  return "The request could not be completed. Try again.";
}

export function hasValidationIssue(error: unknown, path: string): boolean {
  return (
    error instanceof ApiClientError &&
    error.validation?.some((issue) => issue.path === path) === true
  );
}
