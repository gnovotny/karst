// The page as a control client of the service process. On the browser runtime the
// page connects to the service process's control channel like any process does (`browser runtime.connectChannel`) and
// sends the same requests as native `karst inspect` and `karst eject --native`: one request
// frame, then its half-close; the reply is every byte the service process sends until it ends its half.
import { INITIATOR_SIDE, openLink } from "./protocol.js";
import { ExportStreamError, parseExportArchive, splitControlReply } from "./control-stream.js";
import { blake3 } from "./noble-hashes/blake3.js";

export const CONTROL_PROTOCOL = "project-control";
/** `PROJECT_CONTROL_REVISION` of the project service this page drives. */
export const CONTROL_REVISION = 12;
/** The portable manifest every eject tree carries (`PORTABLE_EJECT_MANIFEST_PATH`). */
const EJECT_MANIFEST = "eject.json";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function coded(code, message, extra = {}) {
  return Object.freeze({
    ok: false,
    code,
    message: message.startsWith(`${code}`) ? message : `${code}: ${message}`,
    ...extra,
  });
}

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A file's `b3:` identity as eject manifests record it (`hashCanonicalId("b3:", bytes)`). */
function b3Id(bytes) {
  return `b3:${hex(blake3(bytes, { dkLen: 16 }))}`;
}

/**
 * The manifest's failure for `files`, or undefined: every file it records (authored source,
 * assets, stylesheet, native scaffolding) is present with its exact length and digest, and it
 * names the accepted head the service process exported, as `karst eject --native` checks before writing.
 */
function manifestRefusal(files, result) {
  let manifest;
  try {
    manifest = JSON.parse(decoder.decode(files.get(EJECT_MANIFEST)));
  } catch {
    return `${EJECT_MANIFEST} is not JSON`;
  }
  if (
    manifest?.accepted?.acceptedRevisionId !== result.acceptedRevisionId ||
    manifest?.accepted?.acceptedRecordId !== result.acceptedRecordId
  ) {
    return `${EJECT_MANIFEST} names another accepted head than the export`;
  }
  const rows = [
    ...(manifest.authored ?? []),
    ...(manifest.assets ?? []),
    ...(manifest.stylesheet == null ? [] : [manifest.stylesheet]),
    ...(manifest.native?.scaffolding ?? []),
  ];
  if (!Array.isArray(manifest.authored) || rows.length === 0)
    return `${EJECT_MANIFEST} records no files`;
  for (const row of rows) {
    const bytes = files.get(row?.path);
    if (bytes === undefined) return `exported tree has no ${row?.path}`;
    if (bytes.byteLength !== row.byteLength || b3Id(bytes) !== row.digest)
      return `exported bytes differ at ${row.path}`;
  }
  return undefined;
}

/** SHA-256 in lower-case hex (WebCrypto). */
export async function sha256Hex(bytes) {
  return hex(await crypto.subtle.digest("SHA-256", bytes));
}

/**
 * Sends `request` (one control request object) over `link`, a page connection from
 * `connectChannel`, and collects the reply. Resolves `{ bytes, ended }`: `ended` is true when the service process
 * ended its half normally, false when the connection was reset or the service process's Worker ended first (every
 * byte it sent before that is included). Rejects only when the request cannot be posted.
 */
export function exchangeOverLink(link, request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let settled = false;
    let unwatch = () => {};
    const finish = (ended) => {
      if (settled) return;
      settled = true;
      unwatch();
      counted.close();
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      resolve({ bytes, ended });
    };
    const counted = openLink(link.port, link.counts, INITIATOR_SIDE, {
      message: (message) => {
        if (settled || message === null || typeof message !== "object") return;
        if (message.t === "d" && message.b instanceof ArrayBuffer) {
          const chunk = new Uint8Array(message.b);
          chunks.push(chunk);
          length += chunk.byteLength;
        } else if (message.t === "end") {
          finish(true);
        } else if (message.t === "rst") {
          finish(false);
        }
      },
      messageError: () => finish(false),
      drained: () => finish(false),
    });
    unwatch = link.watch(() => counted.peerGone());
    try {
      const frame = encoder.encode(`${JSON.stringify(request)}\n`);
      counted.post({ t: "d", b: frame.buffer }, [frame.buffer]);
      counted.post({ t: "end" });
    } catch (error) {
      settled = true;
      unwatch();
      counted.close();
      reject(error);
    }
  });
}

/** The reply's header frame as an object; undefined when it is not one newline-terminated JSON object. */
function headerOf(head) {
  try {
    const value = JSON.parse(decoder.decode(head.subarray(0, head.byteLength - 1)));
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      value.protocol !== CONTROL_PROTOCOL ||
      value.revision !== CONTROL_REVISION
    )
      return undefined;
    return value;
  } catch {
    return undefined;
  }
}

/** A control error reply's message, in the shape the CLI prints it, and its `reason` when it has one. */
function refusalOf(error) {
  const detail = Object.entries(error)
    .filter(([key]) => key !== "code")
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" ");
  return coded(
    error.code,
    `${error.code}: project control refused${detail === "" ? "" : ` (${detail})`}`,
    typeof error.reason === "string" ? { reason: error.reason } : {},
  );
}

/**
 * `inspect`: `{ ok: true, service: "running", status }` with the service process's control status (the object
 * `karst inspect` prints), `{ ok: true, service: "starting" }` while the service process published its channel and
 * its service has not started yet, or a coded `{ ok: false, code, message, reason? }` (the error reply's `reason`).
 */
export async function inspectOverLink(link) {
  const { bytes, ended } = await exchangeOverLink(link, {
    protocol: CONTROL_PROTOCOL,
    revision: CONTROL_REVISION,
    method: "inspect",
  });
  let header;
  try {
    const { head, rest } = splitControlReply(bytes);
    if (rest.byteLength !== 0)
      throw new ExportStreamError("inspect reply continues after its frame");
    header = headerOf(head);
  } catch (error) {
    return coded(
      "KST_CONTROL_PROTOCOL_INVALID",
      `project control protocol refused (incomplete-stream): ${error.message}`,
      ended ? {} : { interrupted: true },
    );
  }
  if (header === undefined)
    return coded(
      "KST_CONTROL_PROTOCOL_INVALID",
      "project control protocol refused (invalid-shape): inspect reply",
    );
  if (header.ok !== true)
    return refusalOf(header.error ?? { code: "KST_CONTROL_PROTOCOL_INVALID" });
  if (header.result?.kind === "starting") return Object.freeze({ ok: true, service: "starting" });
  if (header.result?.kind !== "inspect")
    return coded(
      "KST_CONTROL_PROTOCOL_INVALID",
      "project control protocol refused (invalid-shape): inspect reply arm",
    );
  return Object.freeze({ ok: true, service: "running", status: header.result.status });
}

/**
 * `export`: the project as `karst eject --native` writes it, streamed from the service process. Resolves
 * `{ ok: true, files: Map<path, Uint8Array>, acceptedRevisionId, acceptedRecordId }` only when the
 * archive ended with a terminal line whose file count, byte count and SHA-256 match what arrived,
 * and the tree carries its eject manifest. Otherwise a coded `{ ok: false, code, message }`: the service process's
 * own refusal or error, KST_CONTROL_PROTOCOL_INVALID `incomplete-stream` for a cut or mismatched archive (with
 * `interrupted: true` when the connection ended before the archive did), KST_EJECT_INTEGRITY_FAILED for a tree
 * whose manifest is missing or does not match its files.
 */
export async function exportOverLink(
  link,
  { name, database, runtimeUrl, selector },
  { digest = sha256Hex } = {},
) {
  const { bytes, ended } = await exchangeOverLink(link, {
    protocol: CONTROL_PROTOCOL,
    revision: CONTROL_REVISION,
    method: "export",
    name,
    ...(database === undefined ? {} : { database }),
    ...(runtimeUrl === undefined ? {} : { runtimeUrl }),
    ...(selector === undefined ? {} : { selector }),
  });
  const incomplete = (detail) =>
    coded(
      "KST_CONTROL_PROTOCOL_INVALID",
      `project control protocol refused (incomplete-stream): ${detail}`,
      ended ? {} : { interrupted: true },
    );
  let head;
  let rest;
  try {
    ({ head, rest } = splitControlReply(bytes));
  } catch (error) {
    return incomplete(error.message);
  }
  const header = headerOf(head);
  if (header === undefined)
    return coded(
      "KST_CONTROL_PROTOCOL_INVALID",
      "project control protocol refused (invalid-shape): export reply",
    );
  const result =
    header.ok === true && header.result?.kind === "export" ? header.result.result : undefined;
  // Only an exported tree is followed by an archive.
  if ((header.ok !== true || result?.outcome === "refused") && rest.byteLength !== 0) {
    return incomplete("a refusal is followed by bytes");
  }
  if (header.ok !== true)
    return refusalOf(header.error ?? { code: "KST_CONTROL_PROTOCOL_INVALID" });
  if (result?.outcome === "refused") {
    const first = result.diagnostics?.[0];
    return coded(
      typeof first?.code === "string" ? first.code : "KST_EJECT_INTEGRITY_FAILED",
      first?.message ?? "export refused",
    );
  }
  if (result?.outcome !== "exported")
    return coded(
      "KST_CONTROL_PROTOCOL_INVALID",
      "project control protocol refused (invalid-shape): export reply arm",
    );
  let archive;
  try {
    archive = parseExportArchive(rest);
  } catch (error) {
    return incomplete(error.message);
  }
  if (archive.kind === "error") return refusalOf(archive.error);
  if (!ended) return incomplete("the connection ended without its end-of-stream");
  if ((await digest(archive.digested)) !== archive.end.sha256)
    return incomplete("archive digest differs from its end line");
  const files = new Map(archive.files.map((file) => [file.path, file.bytes]));
  if (!files.has(EJECT_MANIFEST))
    return coded("KST_EJECT_INTEGRITY_FAILED", `exported tree has no ${EJECT_MANIFEST}`);
  const differs = manifestRefusal(files, result);
  if (differs !== undefined) return coded("KST_EJECT_INTEGRITY_FAILED", differs);
  return Object.freeze({
    ok: true,
    files,
    acceptedRevisionId: result.acceptedRevisionId,
    acceptedRecordId: result.acceptedRecordId,
  });
}
