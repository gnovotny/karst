export interface RuntimePackageReceipt {
  readonly contentHash: string;
  readonly file: string;
  readonly entries: readonly string[];
}

export function buildRuntimePackage(options: {
  readonly release: string;
  readonly destination: string;
}): Promise<RuntimePackageReceipt>;
