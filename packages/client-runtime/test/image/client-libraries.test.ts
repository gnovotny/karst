import { afterEach, describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  clientModuleUrl,
  createDocumentLibraryTrackerV1,
  ecosystemLibraryIdsHeader,
  ECOSYSTEM_LIBRARY_IDS_EXPORT,
  ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT,
  libraryLinkExports,
  libraryLinkLine,
  libraryLinkPreloadLine,
  type ProgramClientLibrariesV1,
} from "@karst/atlas";
import {
  configureClientLibraries,
  prepareProgramLibraries,
} from "../../src/image/client-libraries";

const encode = (text: string) => new TextEncoder().encode(text);
function moduleOf(text: string) {
  const bytes = encode(text);
  const hash = hashCanonicalId("b3:", bytes);
  return { bytes, hash, url: clientModuleUrl(hash) };
}
const base = moduleOf("base");
const partition = hashCanonicalId("b3:", encode("partition"));
const extension = hashCanonicalId("b3:", encode("extension"));
afterEach(() => vi.unstubAllGlobals());

describe("Program library closure loading", () => {
  it("verifies only static bytes and returns exact root namespaces after loading the link", async () => {
    const root = moduleOf("export default 'catalog';");
    const lazy = moduleOf("export default 'deferred chart';");
    const id = hashCanonicalId("b3:", encode("catalog binding"));
    const link = moduleOf(
      ecosystemLibraryIdsHeader({ catalog: id }) +
        libraryLinkLine({ partition }) +
        libraryLinkPreloadLine([root]) +
        libraryLinkExports([root.url]),
    );
    const modules = [root, lazy, link];
    const refs: ProgramClientLibrariesV1 = {
      binding: { partition },
      link,
      modules,
      roots: [{ ...root, specifier: "catalog", installedLibraryId: id }],
    };
    const namespace = { default: () => "catalog", colliding: "catalog" };
    const importServed = vi.fn(async () => ({
      [ECOSYSTEM_LIBRARY_IDS_EXPORT]: { catalog: id },
      [ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT]: { catalog: namespace },
    }));
    const fetchModule = vi.fn(async (url: string) => {
      const row = modules.find((candidate) => candidate.url === url)!;
      return new Response(row.bytes);
    });
    vi.stubGlobal("fetch", fetchModule);
    const libraryTracker = createDocumentLibraryTrackerV1();
    configureClientLibraries({
      base: base.hash,
      libraryTracker,
      moduleBroker: { importServed, importAuthored: vi.fn() },
    });
    const result = await prepareProgramLibraries(refs);
    expect(result.get("catalog")).toEqual({ installedLibraryId: id, namespace });
    expect(result.get("catalog")?.namespace).toBe(namespace);
    expect(fetchModule.mock.calls.map(([url]) => url).sort()).toEqual([link.url, root.url].sort());
    expect(importServed.mock.calls).toEqual([
      [{ ...link, kind: "library" }, { imageId: link.hash }],
    ]);
    expect(libraryTracker.current()).toEqual({ base: base.hash, partition });
    const beforeConflict = fetchModule.mock.calls.length;
    await expect(
      prepareProgramLibraries({ ...refs, binding: { partition: extension } }),
    ).rejects.toThrow("conflicts");
    expect(fetchModule).toHaveBeenCalledTimes(beforeConflict);
    expect(importServed).toHaveBeenCalledOnce();
  });

  it("retains a failed program attempt's extension and rejects a different base before fetching", async () => {
    const root = moduleOf("export default 'failed program root';");
    const id = root.hash;
    const link = moduleOf(
      ecosystemLibraryIdsHeader({ failed: id }) +
        libraryLinkLine({ partition, extension }) +
        libraryLinkPreloadLine([root]) +
        libraryLinkExports([root.url]),
    );
    const refs: ProgramClientLibrariesV1 = {
      binding: { partition, extension },
      link,
      modules: [link, root],
      roots: [{ ...root, specifier: "failed", installedLibraryId: id }],
    };
    const fetchModule = vi.fn(
      async (url: string) => new Response(url === link.url ? link.bytes : root.bytes),
    );
    vi.stubGlobal("fetch", fetchModule);
    const libraryTracker = createDocumentLibraryTrackerV1();
    const importServed = vi.fn(async () => {
      throw new Error("module evaluation failed");
    });
    const moduleBroker = { importServed, importAuthored: vi.fn() };
    configureClientLibraries({ base: base.hash, libraryTracker, moduleBroker });
    await expect(prepareProgramLibraries(refs)).rejects.toThrow("module evaluation failed");
    expect(libraryTracker.current()).toEqual({ base: base.hash, partition, extension });
    configureClientLibraries({ base: root.hash, libraryTracker, moduleBroker });
    const fetched = fetchModule.mock.calls.length;
    await expect(prepareProgramLibraries(refs)).rejects.toThrow("conflicts");
    expect(fetchModule).toHaveBeenCalledTimes(fetched);
    expect(importServed).toHaveBeenCalledOnce();
  });
});
