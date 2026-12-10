// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import {
  StorageComponentError,
  canonicalBlobValue,
  createHttpStorageRuntime,
  storageUrl,
  type Sha256Factory,
  type StorageFetch,
} from "../src/solid/storage-runtime.js";

const DIGEST = "ab".repeat(32);
const REF = `sha256-${DIGEST}`;

function response(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const normalized = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
    },
    json: async () => body,
  } as Response;
}

function streamedFile(
  chunks: readonly Uint8Array[],
  name = "avatar.png",
  type = "image/png",
): File {
  const file = new File(
    chunks.map((chunk) => new Uint8Array(chunk).buffer),
    name,
    { type },
  );
  Object.defineProperty(file, "stream", {
    configurable: true,
    value: () => {
      let index = 0;
      return {
        getReader: () => ({
          read: async () => {
            const value = chunks[index++];
            return value === undefined
              ? { done: true as const, value: undefined }
              : { done: false as const, value };
          },
          releaseLock: () => undefined,
        }),
      };
    },
  });
  return file;
}

describe("storage blob values", () => {
  it("canonicalizes only the whole blob value shape", () => {
    expect(canonicalBlobValue({ ref: DIGEST, name: "a.png" })).toEqual({
      ref: REF,
      name: "a.png",
    });
    expect(canonicalBlobValue({ ref: REF })).toEqual({ ref: REF });
    expect(() => canonicalBlobValue(`/storage/${REF}`)).toThrow();
    expect(() => canonicalBlobValue({ ref: REF, contentType: "image/png" })).toThrow();
    expect(() => canonicalBlobValue({ ref: REF.toUpperCase() })).toThrow();
  });

  it("projects exactly one canonical same-origin storage URL", () => {
    expect(storageUrl({ ref: REF })).toBe(`/storage/${REF}`);
  });
});

describe("HTTP storage upload", () => {
  const grant = async (): Promise<string> => "grant-token";
  const fixedSha256: Sha256Factory = async () => ({
    init: () => undefined,
    update: () => undefined,
    digest: () => DIGEST,
  });

  it("asks the grant callback, incrementally hashes, and uploads the original File to /storage only", async () => {
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])];
    const file = streamedFile(chunks);
    const hashUpdates: Uint8Array[] = [];
    const createSha256: Sha256Factory = async () => ({
      init: () => undefined,
      update: (value) => {
        hashUpdates.push(value);
      },
      digest: () => DIGEST,
    });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch: StorageFetch = async (url, init) => {
      calls.push({ url, init });
      return response(200, {
        ok: true,
        value: {
          ref: REF,
          contentType: "image/png",
          sizeBytes: 5,
          deduplicated: false,
          visibility: "private",
        },
      });
    };
    const requestGrant = vi.fn(grant);
    const signal = new AbortController().signal;

    const uploaded = await createHttpStorageRuntime({ fetch, createSha256 }).upload({
      grant: requestGrant,
      file,
      signal,
    });

    expect(requestGrant).toHaveBeenCalledTimes(1);
    expect(calls.map(({ url }) => url)).toEqual(["/storage"]);
    expect(hashUpdates).toEqual(chunks);
    expect(calls[0]?.init).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      signal,
      body: file,
    });
    expect(calls[0]?.init.headers).toEqual({
      "content-type": "image/png",
      "x-karst-grant": "grant-token",
      "x-karst-content-sha256": REF,
      "x-karst-filename": "avatar.png",
    });
    expect(uploaded).toEqual({ ref: REF, name: "avatar.png" });
  });

  it("percent-encodes a non-Latin-1 file name header and keeps the original name", async () => {
    const name = "Übersicht 図.png";
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetch: StorageFetch = async (url, init) => {
      calls.push({ url, init });
      return response(200, { ok: true, value: { ref: REF } });
    };

    const uploaded = await createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
      grant,
      file: streamedFile([new Uint8Array([1])], name),
      signal: new AbortController().signal,
    });

    const header = (calls[0]!.init.headers as Record<string, string>)["x-karst-filename"];
    expect(header).toBe("%C3%9Cbersicht%20%E5%9B%B3.png");
    expect(header).toMatch(/^[\x20-\x7e]*$/);
    expect(decodeURIComponent(header!)).toBe(name);
    expect(uploaded).toEqual({ ref: REF, name });
  });

  it("propagates a grant callback rejection unchanged without fetching", async () => {
    const refusal = Object.assign(
      new Error("an upload grant needs a signed-in user when auth is on"),
      {
        code: "KST_STORAGE_REQUEST_INVALID",
        repair: { id: "correct-storage-request", params: { reason: "no-user" } },
      },
    );
    const fetch = vi.fn<StorageFetch>();

    await expect(
      createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
        grant: () => Promise.reject(refusal),
        file: streamedFile([new Uint8Array([1])]),
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(refusal);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("wraps an empty grant as KST_STORAGE_UPLOAD_PROTOCOL_FAILED without fetching", async () => {
    const fetch = vi.fn<StorageFetch>();
    await expect(
      createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
        grant: async () => "",
        file: streamedFile([new Uint8Array([1])]),
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: "StorageComponentError",
      code: "KST_STORAGE_UPLOAD_PROTOCOL_FAILED",
      reason: "upload-protocol",
      message: "storage grant is missing",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves every upload refusal-envelope field", async () => {
    const refusal = {
      ok: false,
      reason: "over-quota",
      code: "KST_STORAGE_QUOTA_EXCEEDED",
      fault: "user" as const,
      message: "storage quota exceeded",
      repair: {
        id: "reduce-storage-usage",
        params: { maxBytes: 128, retryable: false },
      },
    };
    const fetch: StorageFetch = async () => response(413, refusal);

    try {
      await createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
        grant,
        file: streamedFile([new Uint8Array([1])]),
        signal: new AbortController().signal,
      });
      throw new Error("expected upload refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        status: 413,
        reason: refusal.reason,
        code: refusal.code,
        fault: refusal.fault,
        message: refusal.message,
        repair: refusal.repair,
      });
    }
  });

  it("wraps upload fetch rejection as KST_STORAGE_UPLOAD_PROTOCOL_FAILED without fabricating status", async () => {
    const fetch: StorageFetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    try {
      await createHttpStorageRuntime({ fetch }).upload({
        grant,
        file: streamedFile([new Uint8Array([1])]),
        signal: new AbortController().signal,
      });
      throw new Error("expected KST_STORAGE_UPLOAD_PROTOCOL_FAILED");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_UPLOAD_PROTOCOL_FAILED",
        fault: "system",
        reason: "upload-protocol",
        message: "Failed to fetch",
        repair: { id: "report-system-fault", params: { reason: "upload-protocol" } },
      });
      expect((error as StorageComponentError).status).toBeUndefined();
    }
  });

  it.each([
    ["missing value", { ok: true } as const, "storage success value must be an object", 200],
    [
      "non-object value",
      { ok: true, value: "nope" } as const,
      "storage success value must be an object",
      201,
    ],
    ["missing ref", { ok: true, value: {} } as const, "blob ref must be a string", 200],
    [
      "malformed ref",
      { ok: true, value: { ref: "not-a-hash" } } as const,
      "blob ref must be 64 lowercase hex",
      200,
    ],
    [
      "returned-ref mismatch",
      {
        ok: true,
        value: {
          ref: "sha256-cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        },
      } as const,
      "storage upload response ref does not match computed content digest",
      200,
    ],
  ])(
    "wraps malformed upload success (%s) as KST_STORAGE_UPLOAD_PROTOCOL_FAILED with honest status",
    async (_label, body, messagePart, status) => {
      const fetch: StorageFetch = async () => response(status, body);

      try {
        await createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
          grant,
          file: streamedFile([new Uint8Array([1])]),
          signal: new AbortController().signal,
        });
        throw new Error("expected KST_STORAGE_UPLOAD_PROTOCOL_FAILED");
      } catch (error) {
        expect(error).toBeInstanceOf(StorageComponentError);
        expect(error).toMatchObject({
          name: "StorageComponentError",
          code: "KST_STORAGE_UPLOAD_PROTOCOL_FAILED",
          fault: "system",
          reason: "upload-protocol",
          repair: { id: "report-system-fault", params: { reason: "upload-protocol" } },
        });
        expect((error as Error).message).toContain(messagePart);
        expect((error as StorageComponentError).status).toBe(status);
      }
    },
  );

  it("propagates AbortError from upload without remapping to KST_STORAGE_UPLOAD_PROTOCOL_FAILED", async () => {
    const abort = new DOMException("Aborted", "AbortError");
    const fetch: StorageFetch = async () => {
      throw abort;
    };
    await expect(
      createHttpStorageRuntime({ fetch }).upload({
        grant,
        file: streamedFile([new Uint8Array([1])]),
        signal: new AbortController().signal,
      }),
    ).rejects.toBe(abort);
  });

  it("propagates non-AbortError abort reason from upload without remapping to KST_STORAGE_UPLOAD_PROTOCOL_FAILED", async () => {
    const controller = new AbortController();
    const reason = new TypeError("upload superseded");
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });
    const fetch: StorageFetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
          once: true,
        });
        fetchStarted();
      });
    const pending = createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
      grant,
      file: streamedFile([new Uint8Array([1])]),
      signal: controller.signal,
    });
    await started;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it("preserves response status when the upload body is non-JSON (KST_STORAGE_UPLOAD_PROTOCOL_FAILED)", async () => {
    const fetch: StorageFetch = async () =>
      ({
        ok: true,
        status: 201,
        headers: { get: () => null },
        json: async () => {
          throw new SyntaxError("Unexpected token < in JSON");
        },
      }) as unknown as Response;

    try {
      await createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
        grant,
        file: streamedFile([new Uint8Array([1])]),
        signal: new AbortController().signal,
      });
      throw new Error("expected KST_STORAGE_UPLOAD_PROTOCOL_FAILED");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_UPLOAD_PROTOCOL_FAILED",
        fault: "system",
        reason: "upload-protocol",
        status: 201,
        repair: { id: "report-system-fault", params: { reason: "upload-protocol" } },
      });
      expect((error as Error).message).toMatch(/did not contain JSON/);
    }
  });

  it.each([
    [502, { ok: false, reason: "x" }],
    [200, { ok: "yes" }],
  ] as const)(
    "preserves response status %s when the upload envelope is invalid (KST_STORAGE_UPLOAD_PROTOCOL_FAILED)",
    async (status, body) => {
      const fetch: StorageFetch = async () => response(status, body);

      try {
        await createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
          grant,
          file: streamedFile([new Uint8Array([1])]),
          signal: new AbortController().signal,
        });
        throw new Error("expected KST_STORAGE_UPLOAD_PROTOCOL_FAILED");
      } catch (error) {
        expect(error).toBeInstanceOf(StorageComponentError);
        expect(error).toMatchObject({
          name: "StorageComponentError",
          code: "KST_STORAGE_UPLOAD_PROTOCOL_FAILED",
          fault: "system",
          reason: "upload-protocol",
          status,
          repair: { id: "report-system-fault", params: { reason: "upload-protocol" } },
        });
        expect((error as Error).message.toLowerCase()).toContain("invalid envelope");
      }
    },
  );

  it("accepts the same digest returned as bare 64-hex (canonicalized)", async () => {
    const fetch: StorageFetch = async () => response(200, { ok: true, value: { ref: DIGEST } });

    const blob = await createHttpStorageRuntime({ fetch, createSha256: fixedSha256 }).upload({
      grant,
      file: streamedFile([new Uint8Array([1])], "ok.png"),
      signal: new AbortController().signal,
    });
    expect(blob).toEqual({ ref: REF, name: "ok.png" });
  });
});

describe("HTTP storage metadata", () => {
  it.each([["private,no-store", "private-no-store"]] as const)(
    "maps exact cache policy %s",
    async (cacheControl, cache) => {
      const controller = new AbortController();
      const calls: Array<{ url: string; init: RequestInit }> = [];
      const fetch: StorageFetch = async (url, init) => {
        calls.push({ url, init });
        return response(200, undefined, {
          "x-karst-storage-content-type": "image/svg+xml",
          "content-length": "42",
          "cache-control": cacheControl,
        });
      };

      const metadata = await createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: DIGEST, name: "diagram.svg" },
        signal: controller.signal,
      });

      expect(calls).toEqual([
        {
          url: `/storage/${REF}`,
          init: {
            method: "HEAD",
            credentials: "same-origin",
            signal: controller.signal,
          },
        },
      ]);
      expect(metadata).toEqual({
        contentType: "image/svg+xml",
        sizeBytes: 42,
        cache,
        url: `/storage/${REF}`,
      });
    },
  );

  it("propagates abort through the injected HEAD fetch", async () => {
    const controller = new AbortController();
    const reason = new Error("metadata superseded");
    const fetch: StorageFetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
          once: true,
        });
      });
    const pending = createHttpStorageRuntime({ fetch }).metadata({
      blob: { ref: REF },
      signal: controller.signal,
    });

    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
  });

  it("recovers exact StorageComponentError envelope via bounded GET after non-2xx HEAD", async () => {
    const controller = new AbortController();
    const refusal = {
      ok: false as const,
      reason: "not-found",
      code: "KST_STORAGE_ACCESS_DENIED",
      fault: "user" as const,
      message: "unknown storage object",
      repair: { id: "check-storage-authorization", params: { reason: "not-found" } },
    };
    const calls: Array<{ method: string | undefined; range?: string | null }> = [];
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      const method = typeof init.method === "string" ? init.method : "GET";
      const headers = init.headers as Record<string, string> | undefined;
      calls.push({
        method,
        range: headers?.Range ?? headers?.range ?? null,
      });
      if (method === "HEAD") {
        return response(404, undefined);
      }
      // GET recovery — refusal body (never parse HEAD as JSON).
      return {
        // oxlint-disable-next-line typescript/no-misused-spread -- the fake Response is a plain object literal
        ...response(404, refusal),
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as Response;
    };

    try {
      await createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: controller.signal,
      });
      throw new Error("expected metadata refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        status: 404,
        reason: refusal.reason,
        code: refusal.code,
        fault: refusal.fault,
        message: refusal.message,
        repair: refusal.repair,
      });
    }
    expect(calls).toEqual([
      { method: "HEAD", range: null },
      { method: "GET", range: "bytes=0-0" },
    ]);
    // Refusal path consumes JSON; cancel is optional on error bodies.
    void cancelled;
  });

  it("derives metadata from 206 recovery headers and cancels residual body", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") {
        return response(404, undefined);
      }
      return {
        ok: true,
        status: 206,
        headers: {
          get: (name: string) => {
            const map: Record<string, string> = {
              "x-karst-storage-content-type": "image/png",
              "content-range": "bytes 0-0/99",
              "cache-control": "private,no-store",
            };
            return map[name.toLowerCase()] ?? null;
          },
        },
        json: async () => {
          throw new Error("206 body is not JSON");
        },
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as unknown as Response;
    };

    const metadata = await createHttpStorageRuntime({ fetch }).metadata({
      blob: { ref: REF },
      signal: controller.signal,
    });
    expect(metadata).toEqual({
      contentType: "image/png",
      sizeBytes: 99,
      cache: "private-no-store",
      url: `/storage/${REF}`,
    });
    expect(cancelled).toBe(true);
  });

  it("fails with KST_STORAGE_METADATA_PROTOCOL_FAILED after cancelling body when recovery GET returns full 200", async () => {
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") return response(403, undefined);
      return {
        ok: true,
        status: 200,
        headers: {
          get: () => null,
        },
        json: async () => ({}),
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as unknown as Response;
    };

    await expect(
      createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: "StorageComponentError",
      code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
      fault: "system",
      reason: "metadata-protocol",
      repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
    });
    expect(cancelled).toBe(true);
  });

  it("fails with KST_STORAGE_METADATA_PROTOCOL_FAILED when 206 recovery has Content-Length only (no Content-Range)", async () => {
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") return response(404, undefined);
      return {
        ok: true,
        status: 206,
        headers: {
          get: (name: string) => {
            const map: Record<string, string> = {
              "x-karst-storage-content-type": "image/png",
              // One-byte slice length — must never be treated as full object size.
              "content-length": "1",
              "cache-control": "private,no-store",
            };
            return map[name.toLowerCase()] ?? null;
          },
        },
        json: async () => {
          throw new Error("206 body is not JSON");
        },
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as unknown as Response;
    };

    await expect(
      createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: "StorageComponentError",
      code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
      fault: "system",
      reason: "metadata-protocol",
      repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
    });
    expect(cancelled).toBe(true);
  });

  it("fails with KST_STORAGE_METADATA_PROTOCOL_FAILED when 206 recovery has a malformed Content-Range", async () => {
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") return response(404, undefined);
      return {
        ok: true,
        status: 206,
        headers: {
          get: (name: string) => {
            const map: Record<string, string> = {
              "x-karst-storage-content-type": "image/png",
              "content-range": "bytes */99",
              "content-length": "1",
              "cache-control": "private,no-store",
            };
            return map[name.toLowerCase()] ?? null;
          },
        },
        json: async () => ({}),
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as unknown as Response;
    };

    await expect(
      createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: "StorageComponentError",
      code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
      fault: "system",
      reason: "metadata-protocol",
      repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
    });
    expect(cancelled).toBe(true);
  });

  it.each([
    ["wrong start", "bytes 1-1/99"],
    ["wrong end", "bytes 0-9/99"],
    ["zero total", "bytes 0-0/0"],
    ["wildcard total", "bytes 0-0/*"],
    ["malformed", "bytes=0-0/99"],
  ] as const)(
    "fails with KST_STORAGE_METADATA_PROTOCOL_FAILED and cancels body when 206 Content-Range has %s",
    async (_label, contentRange) => {
      let cancelled = false;
      const fetch: StorageFetch = async (_url, init) => {
        if (init.method === "HEAD") return response(404, undefined);
        return {
          ok: true,
          status: 206,
          headers: {
            get: (name: string) => {
              const map: Record<string, string> = {
                "x-karst-storage-content-type": "image/png",
                "content-range": contentRange,
                "content-length": "1",
                "cache-control": "private,no-store",
              };
              return map[name.toLowerCase()] ?? null;
            },
          },
          json: async () => ({}),
          body: {
            cancel: async () => {
              cancelled = true;
            },
          },
        } as unknown as Response;
      };

      await expect(
        createHttpStorageRuntime({ fetch }).metadata({
          blob: { ref: REF },
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
        fault: "system",
        reason: "metadata-protocol",
        status: 206,
        repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
      });
      expect(cancelled).toBe(true);
    },
  );

  it("propagates abort through the recovery GET after non-2xx HEAD", async () => {
    const controller = new AbortController();
    const reason = new Error("recovery superseded");
    let stage: "head" | "get" = "head";
    const fetch: StorageFetch = async (_url, init) => {
      if (stage === "head") {
        stage = "get";
        return response(404, undefined);
      }
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
          once: true,
        });
      });
    };
    const pending = createHttpStorageRuntime({ fetch }).metadata({
      blob: { ref: REF },
      signal: controller.signal,
    });
    // Let HEAD resolve, then abort during recovery GET.
    await Promise.resolve();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it("wraps HEAD fetch TypeError as KST_STORAGE_METADATA_PROTOCOL_FAILED without fabricating status", async () => {
    const fetch: StorageFetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    try {
      await createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: new AbortController().signal,
      });
      throw new Error("expected KST_STORAGE_METADATA_PROTOCOL_FAILED");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
        fault: "system",
        reason: "metadata-protocol",
        message: "Failed to fetch",
        repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
      });
      expect((error as StorageComponentError).status).toBeUndefined();
    }
  });

  it("fails with KST_STORAGE_METADATA_PROTOCOL_FAILED and real response status when recovery GET body is non-JSON", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") {
        return response(404, undefined);
      }
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        json: async () => {
          throw new SyntaxError("Unexpected token < in JSON at position 0");
        },
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as unknown as Response;
    };

    try {
      await createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: controller.signal,
      });
      throw new Error("expected KST_STORAGE_METADATA_PROTOCOL_FAILED");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
        fault: "system",
        reason: "metadata-protocol",
        status: 503,
        repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
      });
      expect((error as Error).message).toMatch(/did not contain JSON/);
      // Status is the real recovery GET status; never fabricated 0/500.
      expect((error as StorageComponentError).status).toBe(503);
    }
    void cancelled;
  });

  it("wraps recovery GET fetch rejection as KST_STORAGE_METADATA_PROTOCOL_FAILED without fabricating status", async () => {
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") return response(404, undefined);
      throw new TypeError("Failed to fetch");
    };
    try {
      await createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: new AbortController().signal,
      });
      throw new Error("expected KST_STORAGE_METADATA_PROTOCOL_FAILED");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageComponentError);
      expect(error).toMatchObject({
        name: "StorageComponentError",
        code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
        fault: "system",
        reason: "metadata-protocol",
        message: "Failed to fetch",
        repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
      });
      expect((error as StorageComponentError).status).toBeUndefined();
    }
  });

  it.each([
    [
      "missing content-type ledger header",
      { "content-length": "42", "cache-control": "private,no-store" },
    ],
    [
      "unknown cache policy",
      {
        "x-karst-storage-content-type": "image/png",
        "content-length": "42",
        "cache-control": "public,max-age=60",
      },
    ],
    [
      "unsafe content-length",
      {
        "x-karst-storage-content-type": "image/png",
        "content-length": "9007199254740992",
        "cache-control": "private,no-store",
      },
    ],
  ] as const)(
    "wraps successful HEAD with %s as KST_STORAGE_METADATA_PROTOCOL_FAILED",
    async (_label, headers) => {
      const fetch: StorageFetch = async () => response(200, undefined, headers);
      try {
        await createHttpStorageRuntime({ fetch }).metadata({
          blob: { ref: REF },
          signal: new AbortController().signal,
        });
        throw new Error("expected KST_STORAGE_METADATA_PROTOCOL_FAILED");
      } catch (error) {
        expect(error).toBeInstanceOf(StorageComponentError);
        expect(error).toMatchObject({
          name: "StorageComponentError",
          code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
          fault: "system",
          reason: "metadata-protocol",
          status: 200,
          repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
        });
      }
    },
  );

  it("fails with KST_STORAGE_METADATA_PROTOCOL_FAILED and cancels body when 206 Content-Range total is unsafe", async () => {
    let cancelled = false;
    const fetch: StorageFetch = async (_url, init) => {
      if (init.method === "HEAD") return response(404, undefined);
      return {
        ok: true,
        status: 206,
        headers: {
          get: (name: string) => {
            const map: Record<string, string> = {
              "x-karst-storage-content-type": "image/png",
              // Positive decimal but not a safe integer — must cancel + KST_STORAGE_METADATA_PROTOCOL_FAILED.
              "content-range": "bytes 0-0/9007199254740992",
              "content-length": "1",
              "cache-control": "private,no-store",
            };
            return map[name.toLowerCase()] ?? null;
          },
        },
        json: async () => ({}),
        body: {
          cancel: async () => {
            cancelled = true;
          },
        },
      } as unknown as Response;
    };

    await expect(
      createHttpStorageRuntime({ fetch }).metadata({
        blob: { ref: REF },
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: "StorageComponentError",
      code: "KST_STORAGE_METADATA_PROTOCOL_FAILED",
      fault: "system",
      reason: "metadata-protocol",
      status: 206,
      repair: { id: "report-system-fault", params: { reason: "metadata-protocol" } },
    });
    expect(cancelled).toBe(true);
  });
});

describe("storage download", () => {
  it("activates and removes an owner-document canonical anchor", () => {
    const runtime = createHttpStorageRuntime({
      fetch: async () => {
        throw new Error("not used");
      },
    });
    const originalCreateElement = document.createElement.bind(document);
    const anchor = originalCreateElement("a");
    const click = vi.spyOn(anchor, "click").mockImplementation(() => {
      expect(anchor.isConnected).toBe(true);
    });
    const createElement = vi
      .spyOn(document, "createElement")
      .mockImplementation((tagName: string) =>
        tagName === "a" ? anchor : originalCreateElement(tagName),
      );

    runtime.download({ blob: { ref: REF, name: "avatar.png" }, ownerDocument: document });

    expect(click).toHaveBeenCalledOnce();
    expect(anchor.getAttribute("href")).toBe(`/storage/${REF}`);
    expect(anchor.getAttribute("download")).toBe("avatar.png");
    expect(anchor.getAttributeNames().sort()).toEqual(["download", "href"]);
    expect(anchor.isConnected).toBe(false);
    createElement.mockRestore();
  });

  it("uses a fixed download fallback and removes the anchor when activation throws", () => {
    const runtime = createHttpStorageRuntime({
      fetch: async () => {
        throw new Error("not used");
      },
    });
    const originalCreateElement = document.createElement.bind(document);
    const anchor = originalCreateElement("a");
    const failure = new Error("activation failed");
    vi.spyOn(anchor, "click").mockImplementation(() => {
      expect(anchor.getAttribute("download")).toBe("download");
      throw failure;
    });
    const createElement = vi
      .spyOn(document, "createElement")
      .mockImplementation((tagName: string) =>
        tagName === "a" ? anchor : originalCreateElement(tagName),
      );

    expect(() => runtime.download({ blob: { ref: REF }, ownerDocument: document })).toThrow(
      failure,
    );
    expect(anchor.isConnected).toBe(false);
    createElement.mockRestore();
  });
});
