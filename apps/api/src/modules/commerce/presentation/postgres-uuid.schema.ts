import { z } from "zod";

// PostgreSQL's uuid type accepts all canonical 128-bit UUID values, including the
// deterministic versionless values used by the immutable Prop Venturas product catalog.
export const postgresUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
