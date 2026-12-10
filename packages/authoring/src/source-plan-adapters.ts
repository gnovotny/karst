export interface InstallReceipt {
  readonly canonicalPath: string;
  readonly savedVersion: string;
}

export type InstallerRefusal =
  | "unsupported-operation"
  | "version-proof-unavailable"
  | "external-writer-observed"
  | "adapter-unavailable";

export type InstallationResult =
  | { readonly kind: "installed"; readonly receipts: readonly InstallReceipt[] }
  | {
      readonly kind: "partial";
      readonly receipts: readonly InstallReceipt[];
      readonly remaining: readonly string[];
    }
  | { readonly kind: "stale" }
  | { readonly kind: "refused"; readonly reason: InstallerRefusal }
  | { readonly kind: "indeterminate" };
