import { legalDocs } from "./legal/legal-docs";

/** Client-rendered, noindex preview routes. The build writes a static shell for each. */
export const v2Paths = [
  "/landing-v2",
  "/landing-v2/legal",
  ...legalDocs.map((doc) => `/landing-v2/legal/${doc.slug}`),
];
