import { Controller, Get, Header, Inject, Param, Req } from "@nestjs/common";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { PolicyService } from "../application/index.js";
import { policyError, type PolicyDocumentType } from "../domain/index.js";
import { policyTypeParamSchema, policyVersionParamSchema } from "./policy-api.schemas.js";
import { Public } from "../../../platform/security/route-audience.js";

interface HttpRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

/** L-01: the policy pages read these. Public on purpose: the text is not secret and visitors need it. */
@Public("Published legal policies are readable by visitors before they sign up.")
@Controller("policies")
export class PublicPolicyApiController {
  constructor(@Inject(PolicyService) private readonly policies: PolicyService) {}

  @Get(":type")
  @Header("Cache-Control", "no-cache")
  async page(
    @Param("type", new ZodValidationPipe(policyTypeParamSchema)) type: PolicyDocumentType,
    @Req() request: HttpRequest,
  ) {
    return envelope(request, await this.policies.pageView(type));
  }

  @Get(":type/versions/:version")
  @Header("Cache-Control", "no-cache")
  async version(
    @Param("type", new ZodValidationPipe(policyTypeParamSchema)) type: PolicyDocumentType,
    @Param("version", new ZodValidationPipe(policyVersionParamSchema)) version: string,
    @Req() request: HttpRequest,
  ) {
    const document = await this.policies.version(type, version);
    if (document === null) {
      throw policyError("POLICY_VERSION_NOT_FOUND", "That version was not found.");
    }
    return envelope(request, document);
  }
}
