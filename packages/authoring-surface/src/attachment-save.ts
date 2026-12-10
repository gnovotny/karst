/**
 * `attachment_save` (`ATTACHMENT_SAVE_TOOL_SPEC_V1`): one attachment the user sent in this Helm
 * chat, named by the id its `<karst-attachments>` block lists, saved as sent to an asset path under
 * `src/` or `public/` as one revision (the runtime's `saveProjectAsset`).
 *
 * The tool checks what the gate would otherwise refuse uncoded or late, and refuses it as
 * KST_ATTACHMENT_SAVE_REFUSED with a reason the model can act on:
 *
 *     attachment_save {attachment: "k3f9q…", path: "public/logo.jpg"}   (a PNG was sent)
 *       → refused, reason bytes-mismatch, expected ".png"
 *
 * The path checks run before the attachment is read; the bytes checks (type, size, the project's
 * asset count and total against the accepted set) after. The gate's admission then runs unchanged.
 */
import {
  fixProjectChangeDiagnostic,
  type GateDiagnostic,
} from "@karst/authoring/project-authoring-wire";
import { isHostAssetPathV1 } from "@karst/app-host/asset-path";
import { reservedHostPathV1 } from "@karst/app-host/reserved-host-paths";
import {
  PROJECT_ASSET_LIMITS_V2,
  binaryAssetMimeFromBytes,
  projectAssetMimeForPathV2,
  projectAssetMimeOfV2,
} from "@karst/nf-transform/project-asset-roster";

import { serveRegisteredDiagnosticV1 } from "./final-authoring-surface.js";
import type { SourceTargetResultV1 } from "./source-target-contract.js";
import {
  MissingAttachmentKeyError,
  ownWorkingDraftInvocationContextV1,
  type ToolInvocationContextV1,
  type ToolInvocationIdV1,
} from "./tool-invocation-context-v1.js";

/** KST_ATTACHMENT_SAVE_REFUSED's closed reasons (the registry row explains each). */
export type AttachmentSaveRefusalReasonV1 =
  | "outside-roots"
  | "reserved-path"
  | "source-file"
  | "suffix"
  | "public-path"
  | "unknown-attachment"
  | "no-conversation"
  | "bytes-mismatch"
  | "too-large"
  | "asset-count"
  | "asset-bytes";

/** The calling chat's attachment as sent: an image's decoded bytes, a file's text as UTF-8. */
export type AttachmentSaveReadV1 =
  | { readonly kind: "read"; readonly bytes: Uint8Array }
  /** No attachment of the chat has the id, or two different ones do. */
  | { readonly kind: "missing" }
  /** The chat's Pi process has no conversation yet. */
  | { readonly kind: "no-conversation" }
  /** A coded refusal of the read itself (KST_HELM_ATTACHMENT_UNREADABLE). */
  | { readonly kind: "refused"; readonly diagnostic: GateDiagnostic };

/** One asset of the accepted head: its path and bytes, as its loaded material holds them. */
export interface AttachmentSaveAssetV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface AttachmentSavePortsV1 {
  /** Attachment `id` of the conversation that holds this grant's agent attachment, never another's. */
  read(id: string): Promise<AttachmentSaveReadV1>;
  /** The accepted head's assets. */
  assets(): Promise<readonly AttachmentSaveAssetV1[]>;
  /** The save: `saveProjectAsset`, recovered by the invocation id. */
  save(request: {
    readonly attachmentKey: string;
    readonly invocationId: ToolInvocationIdV1;
    readonly path: string;
    readonly bytes: Uint8Array;
  }): Promise<SourceTargetResultV1>;
}

/** Source suffixes: the source tools write them, never an asset save (ruling 9). */
const SOURCE_SUFFIXES = new Set([".ts", ".tsx", ".css"]);

function refusal(
  reason: AttachmentSaveRefusalReasonV1,
  message: string,
  extra: {
    readonly expected?: string;
    readonly suggestedPath?: string;
    readonly reserved?: string;
  } = {},
): GateDiagnostic {
  return serveRegisteredDiagnosticV1({
    code: "KST_ATTACHMENT_SAVE_REFUSED",
    fault: "user",
    message: `KST_ATTACHMENT_SAVE_REFUSED: ${message}`,
    repair: { id: "fix-attachment-save", params: { reason, ...extra } },
  });
}

function suffixOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot <= path.lastIndexOf("/") ? "" : path.slice(dot).toLowerCase();
}

/**
 * The reserved row a `public/` file's URL falls under. Unlike a folder save's check
 * (`publicFileReservedHostPathV1`), every path under `/assets` counts: Karst publishes its own
 * files there (`catalog.json`, `routes.json`, ...), and a project file at one of their names fails
 * the publication instead of refusing.
 */
const reservedPublicUrl = (served: string) => reservedHostPathV1(`/${served}`, "page");

/**
 * Why `path` cannot take an attachment, before anything is read: not a file under `public/` or
 * `src/`, a URL the host owns, a source suffix, no asset suffix there, or a `public/` name the
 * host cannot serve. Its lower-case form is suggested unless `assetPaths` (the accepted head's)
 * already holds it. Undefined when the path may take one.
 */
export function attachmentSavePathRefusalV1(
  path: string,
  assetPaths: ReadonlySet<string> = new Set(),
): GateDiagnostic | undefined {
  const segments = path.split("/");
  const root = segments[0];
  if (
    (root !== "public" && root !== "src") ||
    segments.length < 2 ||
    path.includes("\\") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  )
    return refusal(
      "outside-roots",
      `${JSON.stringify(path.slice(0, 256))} is not a file under public/ or src/: name one such as public/logo.png, with no empty, . or .. segment`,
    );
  const served = root === "public" ? path.slice("public/".length) : undefined;
  const reserved = served === undefined ? undefined : reservedPublicUrl(served);
  if (reserved !== undefined)
    return refusal(
      "reserved-path",
      `${path} would be served at /${served}, which Karst itself answers (${reserved.id}): choose another name under public/`,
      { reserved: reserved.id },
    );
  const suffix = suffixOf(path);
  if (SOURCE_SUFFIXES.has(suffix))
    return refusal(
      "source-file",
      `${path} is a source file, not an asset: write ${suffix} files with source_edit`,
    );
  if (projectAssetMimeForPathV2(path) === undefined)
    return refusal(
      "suffix",
      root === "src"
        ? `${path} has no image or font suffix: under src/ only .png, .jpg, .jpeg, .woff and .woff2 files are assets (a stylesheet url() reads them); save other files under public/`
        : `${path} has no asset suffix: use the attachment's type, such as .png, .jpg, .svg, .json, .txt or .csv`,
    );
  if (served !== undefined && !isHostAssetPathV1(served)) {
    const lowerCase = served.toLowerCase();
    const suggested =
      isHostAssetPathV1(lowerCase) &&
      reservedPublicUrl(lowerCase) === undefined &&
      !assetPaths.has(`public/${lowerCase}`)
        ? `public/${lowerCase}`
        : undefined;
    return refusal(
      "public-path",
      `${path} cannot be served: each name under public/ uses lower-case letters, digits, '.', '_' and '-', starting with a letter or digit` +
        (suggested === undefined ? "" : `; use ${suggested}`),
      suggested === undefined ? {} : { suggestedPath: suggested },
    );
  }
  return undefined;
}

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true });

function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    UTF8_FATAL.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Why attachment `id`'s `bytes` cannot be saved at `path` over the accepted `assets`: not the type
 * the suffix names (the type they are is named), over the per-file size, or past the project's
 * asset count or total once `path` holds them. Undefined when they fit.
 */
export function attachmentSaveBytesRefusalV1(
  id: string,
  path: string,
  bytes: Uint8Array,
  assets: readonly AttachmentSaveAssetV1[],
): GateDiagnostic | undefined {
  const limits = PROJECT_ASSET_LIMITS_V2;
  if (bytes.byteLength > limits.fileBytes)
    return refusal(
      "too-large",
      `attachment ${id} is ${String(bytes.byteLength)} bytes, over the ${String(limits.fileBytes)} bytes one asset may hold`,
    );
  if (projectAssetMimeOfV2(path, bytes) === undefined) {
    const sniffed = binaryAssetMimeFromBytes(bytes);
    const expected =
      sniffed === "image/png"
        ? ".png"
        : sniffed === "image/jpeg"
          ? ".jpg"
          : bytes.byteLength > 0 && sniffed === undefined && isText(bytes)
            ? "text"
            : undefined;
    const stem = path.slice(0, path.length - suffixOf(path).length);
    return refusal(
      "bytes-mismatch",
      expected === undefined
        ? `attachment ${id} is not a ${suffixOf(path)} file${bytes.byteLength === 0 ? ": it is empty" : ""}`
        : expected === "text"
          ? `attachment ${id} is a text file, not a ${suffixOf(path)} file: save it under public/ with a text suffix such as .txt, .csv, .json or .svg`
          : `attachment ${id} is a ${expected === ".png" ? "PNG" : "JPEG"} image, not a ${suffixOf(path)} file: save it as ${stem}${expected}`,
      expected === undefined ? {} : { expected },
    );
  }
  const others = assets.filter((asset) => asset.path !== path);
  if (others.length + 1 > limits.count)
    return refusal(
      "asset-count",
      `the project holds ${String(others.length)} assets; saving ${path} would pass the ${String(limits.count)}-asset limit`,
    );
  const total = others.reduce((sum, asset) => sum + asset.bytes.byteLength, 0) + bytes.byteLength;
  if (total > limits.bytes)
    return refusal(
      "asset-bytes",
      `the project's assets would total ${String(total)} bytes with ${path}, over the ${String(limits.bytes)}-byte limit`,
    );
  return undefined;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

/** A save that never reached the gate. */
function refused(path: string, diagnostic: GateDiagnostic) {
  return Object.freeze({
    revision: 1,
    status: "refused",
    path,
    diagnostics: Object.freeze([diagnostic]),
  });
}

/**
 * `attachment_save`'s handler over the calling conversation's `ports`. A saved result that
 * replaced another file under `public/` carries `reload`: the release has no piece for a `public/`
 * file, so an open page shows the new bytes only once it requests the path again.
 */
export function attachmentSaveToolV1(
  ports: AttachmentSavePortsV1,
): (args: Record<string, unknown>, context: ToolInvocationContextV1) => Promise<unknown> {
  return async (args, context) => {
    const trusted = ownWorkingDraftInvocationContextV1(context);
    const key = trusted.attachment?.key;
    if (key === undefined)
      throw new MissingAttachmentKeyError(trusted.attachment?.client ?? "other");
    const { attachment: id, path, ...extra } = args;
    if (typeof id !== "string" || typeof path !== "string" || Object.keys(extra).length > 0)
      return refused(
        typeof path === "string" ? path : "",
        serveRegisteredDiagnosticV1(
          fixProjectChangeDiagnostic({
            reason: "attachment_save takes exactly {attachment: string, path: string}",
            path: "attachment_save",
          }),
        ),
      );
    const pathRefusal = attachmentSavePathRefusalV1(path);
    if (pathRefusal !== undefined) {
      // Only its lower-case suggestion reads the accepted assets: it is dropped when they hold a
      // file there, or do not read, so the refusal never depends on the read.
      const suggested = pathRefusal.repair?.params?.suggestedPath;
      if (typeof suggested !== "string") return refused(path, pathRefusal);
      const taken = await ports.assets().then(
        (assets) => assets.some((asset) => asset.path === suggested),
        () => true,
      );
      return refused(
        path,
        (taken ? attachmentSavePathRefusalV1(path, new Set([suggested])) : undefined) ??
          pathRefusal,
      );
    }
    const read = await ports.read(id);
    if (read.kind === "refused") return refused(path, serveRegisteredDiagnosticV1(read.diagnostic));
    if (read.kind === "no-conversation")
      return refused(
        path,
        refusal(
          "no-conversation",
          "this chat has no conversation yet, so it holds no attachment: ask the user to send the attachment with a message",
        ),
      );
    if (read.kind === "missing")
      return refused(
        path,
        refusal(
          "unknown-attachment",
          `no attachment of this chat has the id ${JSON.stringify(id.slice(0, 64))}: use an id a <karst-attachments> block of this chat lists`,
        ),
      );
    const assets = await ports.assets();
    const bytesRefusal = attachmentSaveBytesRefusalV1(id, path, read.bytes, assets);
    if (bytesRefusal !== undefined) return refused(path, bytesRefusal);
    const result = await ports.save({
      attachmentKey: key,
      invocationId: trusted.invocationId,
      path,
      bytes: read.bytes,
    });
    // Equal bytes at the path are a retry whose first attempt saved them, which replaced nothing
    // this call can name.
    const before = assets.find((asset) => asset.path === path);
    const replaced =
      result.status === "saved" &&
      path.startsWith("public/") &&
      before !== undefined &&
      !sameBytes(before.bytes, read.bytes);
    return Object.freeze({
      ...result,
      path,
      diagnostics: result.diagnostics.map(serveRegisteredDiagnosticV1),
      ...(replaced
        ? {
            reload: `${path} replaced an earlier file: a page that is already open shows the new one only after it reloads`,
          }
        : {}),
    });
  };
}
