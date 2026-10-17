import { BadRequestException, Injectable, type PipeTransform } from "@nestjs/common";

@Injectable()
export class ZodValidationPipe<Output> implements PipeTransform<unknown, Output> {
  constructor(
    private readonly schema: {
      safeParse(value: unknown):
        | { success: true; data: Output }
        | {
            success: false;
            error: { issues: readonly { path: readonly PropertyKey[]; code: string }[] };
          };
    },
  ) {}

  transform(value: unknown): Output {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        code: "VALIDATION_FAILED",
        message: "Request validation failed",
        details: result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          code: issue.code,
        })),
      });
    }
    return result.data;
  }
}
