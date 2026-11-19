import "reflect-metadata";

export const ROUTE_AUDIENCE_METADATA = "prop-venturas:route-audience";

/** Who may call a route. The marker names the caller; the handler still authenticates it. */
export type RouteAudienceKind = "PUBLIC" | "TRADER" | "ADMIN" | "SUPPORT" | "INTERNAL";

export interface RouteAudience {
  readonly kind: RouteAudienceKind;
  /** Why the route needs no session (public routes only; pinned by the coverage test). */
  readonly reason?: string;
}

type RouteAudienceDecorator = <T>(
  target: object,
  propertyKey?: string | symbol,
  descriptor?: TypedPropertyDescriptor<T>,
) => void;

/**
 * A-01: one marker per class or handler. A class marker covers every handler of the class; a
 * method marker overrides it. A second marker on the same class or method throws when the class
 * loads, so an ambiguous route can never boot.
 */
function marker(audience: RouteAudience): RouteAudienceDecorator {
  const frozen = Object.freeze({ ...audience });
  return (target, propertyKey, descriptor) => {
    const holder: unknown = descriptor === undefined ? target : descriptor.value;
    if (typeof holder !== "function") throw new Error("ROUTE_AUDIENCE_TARGET_INVALID");
    if (Reflect.hasOwnMetadata(ROUTE_AUDIENCE_METADATA, holder)) {
      const name = propertyKey === undefined ? holder.name : String(propertyKey);
      throw new Error(`ROUTE_AUDIENCE_DUPLICATE: ${name} already declares an audience`);
    }
    Reflect.defineMetadata(ROUTE_AUDIENCE_METADATA, frozen, holder);
  };
}

/** Anyone may call the route without a session. The reason is mandatory (at least 20 characters). */
export const Public = (reason: string): RouteAudienceDecorator => {
  if (typeof reason !== "string" || reason.trim().length < 20) {
    throw new Error("ROUTE_AUDIENCE_PUBLIC_REASON_REQUIRED");
  }
  return marker({ kind: "PUBLIC", reason: reason.trim() });
};

/** A signed-in trader calls the route; the handler checks the trader session. */
export const TraderRoute = (): RouteAudienceDecorator => marker({ kind: "TRADER" });

/** An admin calls the route; the handler checks the admin session and permission. */
export const AdminRoute = (): RouteAudienceDecorator => marker({ kind: "ADMIN" });

/** A support agent calls the route; the handler checks the support session. */
export const SupportRoute = (): RouteAudienceDecorator => marker({ kind: "SUPPORT" });

/** Another Prop Venturas service calls the route; the handler checks the internal token. */
export const InternalRoute = (): RouteAudienceDecorator => marker({ kind: "INTERNAL" });

/** The audience of a handler: its own marker first, then its controller's (S-13, S-05/S-06 read it). */
export function readRouteAudience(
  handler: unknown,
  controller: unknown,
): RouteAudience | undefined {
  const own =
    typeof handler === "function"
      ? (Reflect.getOwnMetadata(ROUTE_AUDIENCE_METADATA, handler) as RouteAudience | undefined)
      : undefined;
  if (own !== undefined) return own;
  return typeof controller === "function"
    ? (Reflect.getMetadata(ROUTE_AUDIENCE_METADATA, controller) as RouteAudience | undefined)
    : undefined;
}
