/**
 * Project-authored storage capability declaration. Storage is supplied by the
 * executing server capability module; the release interface does not expose
 * the private storage ledger, provider, grant, or serving implementation.
 */
declare namespace __karst_dts {
  type BlobValue = {
    readonly ref: string;
    readonly name?: string;
  };

  type StorageMetadata = {
    readonly size: number;
    readonly contentType: string;
    readonly state: "pending" | "attached" | "orphaned";
  };

  type UploadPolicy = {
    readonly accept: string | readonly string[];
    readonly maxBytes?: number;
  };

  type StorageCapability = {
    metadata(blob: BlobValue): Promise<StorageMetadata>;
    grantUpload(policy: UploadPolicy): Promise<string>;
  };
}

/** The executing server replaces this refusal surface with its scoped capability. */
export const Storage: __karst_dts.StorageCapability = new Proxy(
  {} as __karst_dts.StorageCapability,
  {
    get() {
      throw Object.assign(
        new Error("Storage is available only inside admitted Karst server execution"),
        { code: "KARST_CAPABILITY_CONTEXT_REQUIRED" },
      );
    },
  },
);
