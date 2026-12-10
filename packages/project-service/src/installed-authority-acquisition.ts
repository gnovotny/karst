import type { ProjectInstalledCheckerAuthorityAcquisitionWorkV1 } from "@karst/authoring/project-session";

type InstalledAuthorityRosterV1 = "packages" | "exports" | "files" | "native-bindings";

/** Actual cold work used to turn retained installation records into compiler authority. */
type InstalledAuthorityAcquisitionEventV1 =
  | Readonly<{
      kind: "roster-entry-visited";
      roster: InstalledAuthorityRosterV1;
    }>
  | Readonly<{ kind: "file-read-started"; path: string }>
  | Readonly<{ kind: "file-read-completed"; path: string; bytes: number }>
  | Readonly<{ kind: "authority-decode-started"; id: string }>
  | Readonly<{ kind: "authority-decode-completed"; id: string; bytes: number }>
  | Readonly<{ kind: "bytes-hash-started" }>
  | Readonly<{ kind: "bytes-hash-completed"; bytes: number }>
  | Readonly<{ kind: "source-parse-started"; path: string }>
  | Readonly<{ kind: "source-parse-completed"; path: string }>
  | Readonly<{ kind: "closure-entry-visited" }>
  | Readonly<{ kind: "closure-edge-visited" }>
  | Readonly<{ kind: "metadata-scan-started"; path: string }>
  | Readonly<{ kind: "metadata-scan-completed"; path: string; entries: number }>
  | Readonly<{ kind: "identity-hash-started" }>
  | Readonly<{ kind: "identity-hash-completed"; bytes: number }>;

export type ObserveInstalledAuthorityAcquisitionV1 = (
  event: InstalledAuthorityAcquisitionEventV1,
) => void;

export type InstalledAuthorityAcquisitionWorkV1 = ProjectInstalledCheckerAuthorityAcquisitionWorkV1;

type MutableAcquisitionWork = {
  -readonly [
    K in keyof InstalledAuthorityAcquisitionWorkV1
  ]: InstalledAuthorityAcquisitionWorkV1[K];
};

function emptyWork(): MutableAcquisitionWork {
  return {
    installedPackageEntriesVisited: 0,
    installedExportEntriesVisited: 0,
    installedFileEntriesVisited: 0,
    installedNativeBindingEntriesVisited: 0,
    fileReadsStarted: 0,
    fileReadsCompleted: 0,
    fileBytesRead: 0,
    base64DecodesStarted: 0,
    base64DecodesCompleted: 0,
    base64BytesDecoded: 0,
    hashesStarted: 0,
    hashesCompleted: 0,
    hashBytes: 0,
    parsesStarted: 0,
    parsesCompleted: 0,
    closureEntriesVisited: 0,
    closureEdgesVisited: 0,
    metadataScansStarted: 0,
    metadataScansCompleted: 0,
    metadataEntriesVisited: 0,
    identityHashesStarted: 0,
    identityHashesCompleted: 0,
    identityHashBytes: 0,
  };
}

function frozenWork(work: MutableAcquisitionWork): InstalledAuthorityAcquisitionWorkV1 {
  return Object.freeze({ ...work });
}

/** One private meter shared by Solid, catalog, native, and library acquisition. */
export function installedAuthorityAcquisitionMeterV1(): Readonly<{
  observe: ObserveInstalledAuthorityAcquisitionV1;
  work: () => InstalledAuthorityAcquisitionWorkV1;
}> {
  const work = emptyWork();
  const observe: ObserveInstalledAuthorityAcquisitionV1 = (event) => {
    switch (event.kind) {
      case "roster-entry-visited": {
        const field =
          event.roster === "packages"
            ? "installedPackageEntriesVisited"
            : event.roster === "exports"
              ? "installedExportEntriesVisited"
              : event.roster === "files"
                ? "installedFileEntriesVisited"
                : "installedNativeBindingEntriesVisited";
        work[field] += 1;
        break;
      }
      case "file-read-started":
        work.fileReadsStarted += 1;
        break;
      case "file-read-completed":
        work.fileReadsCompleted += 1;
        work.fileBytesRead += event.bytes;
        break;
      case "authority-decode-started":
        work.base64DecodesStarted += 1;
        break;
      case "authority-decode-completed":
        work.base64DecodesCompleted += 1;
        work.base64BytesDecoded += event.bytes;
        break;
      case "bytes-hash-started":
        work.hashesStarted += 1;
        break;
      case "bytes-hash-completed":
        work.hashesCompleted += 1;
        work.hashBytes += event.bytes;
        break;
      case "source-parse-started":
        work.parsesStarted += 1;
        break;
      case "source-parse-completed":
        work.parsesCompleted += 1;
        break;
      case "closure-entry-visited":
        work.closureEntriesVisited += 1;
        break;
      case "closure-edge-visited":
        work.closureEdgesVisited += 1;
        break;
      case "metadata-scan-started":
        work.metadataScansStarted += 1;
        break;
      case "metadata-scan-completed":
        work.metadataScansCompleted += 1;
        work.metadataEntriesVisited += event.entries;
        break;
      case "identity-hash-started":
        work.identityHashesStarted += 1;
        break;
      case "identity-hash-completed":
        work.identityHashesCompleted += 1;
        work.identityHashBytes += event.bytes;
        break;
    }
  };
  return Object.freeze({ observe, work: () => frozenWork(work) });
}
