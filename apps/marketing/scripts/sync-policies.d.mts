export declare const POLICY_TYPES: readonly string[];
export declare function snapshotFromViews(
  views: Readonly<Record<string, unknown>>,
  generatedAt: string,
): {
  snapshot: { generatedAt: string; documents: Record<string, Record<string, unknown>> };
  skipped: string[];
};
