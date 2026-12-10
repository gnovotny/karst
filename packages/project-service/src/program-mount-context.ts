import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { programMountSitesV1, type ProgramMountSiteV1 } from "@karst/client-compiler/source-only";
import { decodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { authoredSiteRefKey, type AuthoredSiteRef } from "@karst/atlas";
import type { ProgramMountTargetV1 } from "@karst/authoring-surface/program-contract";

export interface ProgramMountContextV1 {
  readonly modulePath: string;
  /** Null above the source byte bound; the model reads the named module through its tools. */
  readonly moduleSource: string | null;
  readonly propsExpression: string | null;
  readonly propsExpressionOmitted?: true;
}

export const PROGRAM_MOUNT_SOURCE_MAX_BYTES = 32 * 1024;
type History = Pick<
  NativeAcceptedProjectHistory,
  "loadAcceptedRevision" | "loadAuthoredSiteRoster"
>;
interface MountSource {
  readonly sites: readonly ProgramMountSiteV1[];
  readonly sources: ReadonlyMap<string, Uint8Array>;
}
// The current accepted occurrence is the invalidation boundary; old pages can still request theirs.
const latest = new WeakMap<History, { key: string; source: Promise<MountSource> }>();

async function mountSource(
  history: History,
  selector: AcceptedProjectRevisionSelectorV2,
): Promise<MountSource> {
  const key = JSON.stringify([selector.acceptedRevisionId, selector.acceptedRecordId]);
  const prior = latest.get(history);
  if (prior?.key === key) return prior.source;
  const source = (async () => {
    const loaded = await history.loadAcceptedRevision(selector);
    if (loaded.kind !== "loaded") throw new TypeError("accepted mount source is unavailable");
    if (
      loaded.value.acceptedRevisionId !== selector.acceptedRevisionId ||
      loaded.value.acceptedRecordId !== selector.acceptedRecordId
    ) {
      throw new TypeError("accepted mount source returned another occurrence");
    }
    const roster = await history.loadAuthoredSiteRoster(loaded.value.authoredSites.rosterId);
    if (
      roster.kind !== "loaded" ||
      roster.value.acceptedRevisionId !== selector.acceptedRevisionId ||
      roster.value.acceptedRecordId !== selector.acceptedRecordId
    )
      throw new TypeError("accepted mount roster is unavailable");
    const materials = new Map(
      loaded.material.normalized.material
        .filter((row) => row.kind === "module")
        .map((row) => [row.id, row.bytes]),
    );
    const files = loaded.material.normalized.nodes.flatMap((row) => {
      if (row.kind !== "leaf" || row.value.kind !== "module") return [];
      const bytes = materials.get(row.value.nfId);
      if (bytes === undefined)
        throw new TypeError("accepted mount module lacks normalized material");
      return [{ path: row.value.path, nf: decodeRetainedNfModule(bytes, row.value.nfId) }];
    });
    return Object.freeze({
      sites: programMountSitesV1(files, roster.roster),
      sources: new Map(loaded.material.source.files.map((file) => [file.path, file.bytes])),
    });
  })();
  latest.set(history, { key, source });
  try {
    return await source;
  } catch (error) {
    if (latest.get(history)?.source === source) latest.delete(history);
    throw error;
  }
}

export async function resolveProgramMountContext(
  history: History,
  selector: AcceptedProjectRevisionSelectorV2,
  address: AuthoredSiteRef,
): Promise<ProgramMountContextV1 | null> {
  const source = await mountSource(history, selector);
  const key = authoredSiteRefKey(address);
  const site = source.sites.find((row) => authoredSiteRefKey(row.address) === key);
  if (site === undefined) return null;
  const bytes = source.sources.get(site.modulePath);
  if (bytes === undefined) throw new TypeError("accepted mount source module is absent");
  let context: ProgramMountContextV1 = {
    modulePath: site.modulePath,
    propsExpression: site.propsExpression,
    moduleSource:
      bytes.byteLength <= PROGRAM_MOUNT_SOURCE_MAX_BYTES
        ? new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        : null,
  };
  const fits = () =>
    new TextEncoder().encode(programMountContextMessage(context)).byteLength <=
    PROGRAM_MOUNT_SOURCE_MAX_BYTES;
  if (!fits()) context = { ...context, moduleSource: null };
  if (!fits()) context = { ...context, propsExpression: null, propsExpressionOmitted: true };
  if (!fits()) throw new TypeError("accepted mount module path exceeds context byte bound");
  return Object.freeze(context);
}

export async function listProgramMountTargets(
  history: History,
  selector: AcceptedProjectRevisionSelectorV2,
): Promise<readonly ProgramMountTargetV1[]> {
  const source = await mountSource(history, selector);
  return Object.freeze(
    source.sites.flatMap((site) =>
      site.literalName === null ||
      site.literalName.length === 0 ||
      new TextEncoder().encode(site.literalName).byteLength > 128
        ? []
        : [
            Object.freeze({
              name: site.literalName,
              modulePath: site.modulePath,
              propsExpression: site.propsExpression,
              programId: null,
            }),
          ],
    ),
  );
}

/** Rendered user-message context; compiled system prompt bytes remain untouched. */
export function programMountContextMessage(context: ProgramMountContextV1): string {
  return [
    "Application Program mount context:",
    `Module: ${context.modulePath}`,
    context.propsExpressionOmitted === true
      ? "Props expression exceeds the message byte bound. Read this module with the source tools."
      : `Props expression: ${context.propsExpression ?? "(no explicit props expression)"}`,
    context.moduleSource === null
      ? "Module source exceeds the message byte bound. Read this module with the source tools."
      : `Module source:\n${context.moduleSource}`,
  ].join("\n");
}
