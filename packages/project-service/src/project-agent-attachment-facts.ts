import type { AcceptedSourceSnapshotV1 } from "@karst/authoring/project-authoring-wire";
import {
  INLINE_SOURCE_MAX_BYTES,
  INLINE_SOURCE_MAX_FILES,
  type AgentPromptProjectFacts,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { APP_CONFIG_PATH_V1 } from "@karst/authoring-surface/app-settings";
import { projectAuthoringHeadV2 } from "@karst/authoring-surface/authoring-results-v2";
import type { NormProject } from "@karst/nf-transform";
import { INTERNAL_CSS_ENTRY_PATH } from "@karst/style-engine/project-authority";

import { readAppSettingsV1 } from "./app-settings-write.js";
import { RELEASE_DIRECT_PACKAGES } from "./release-direct-packages.js";
import type { ProjectPublicationReceipt } from "./publication-receipt.js";

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type AcceptedPublicationFacts = Pick<
  ProjectPublicationReceipt,
  "acceptedHead" | "carrier" | "stylesheetGraph"
>;

export interface ComposeProjectAgentAttachmentFactsInput {
  readonly source: AcceptedSourceSnapshotV1;
  readonly publication: AcceptedPublicationFacts | null;
  /** Selected by the project composition; never inferred from accepted source. */
  readonly clientEnabled: boolean;
  /**
   * The attaching conversation's working draft, resolved by the composition
   * root exactly when this project serves source-authoring revision 3. This
   * module reads it and does not resolve it: the draft store, the acceptance
   * follow-up and the base check all live behind one shared bind, and a
   * second reader here would reintroduce a divergence that was already
   * repaired twice.
   */
  readonly workingDraft?: AgentPromptProjectFacts["workingDraft"];
  /** The startup-bound `routing` configuration, which the served accepted revision admitted. */
  readonly routing?: AgentPromptProjectFacts["routing"];
  /**
   * The accepted snapshot's no-`access` collections, capped, passed in by the composition root when
   * auth is enabled and omitted otherwise. An empty list adds nothing. This module parses nothing.
   */
  readonly noAccessCollections?: AgentPromptProjectFacts["noAccessCollections"];
  /**
   * The snapshot's NF, which locates the app config's fields for the settings read; required with
   * `clientEnabled` unless the start is held.
   */
  readonly acceptedNorm?: Pick<NormProject, "files">;
  /**
   * A held history-sourced start's refusal rows. Its head has no recovered NF, so the facts carry
   * no app settings.
   */
  readonly heldStart?: AgentPromptProjectFacts["heldStart"];
}

function comparePaths(left: { readonly path: string }, right: { readonly path: string }): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

function inlineSource(
  files: readonly {
    readonly path: string;
    readonly bytes: Uint8Array;
  }[],
): AgentPromptProjectFacts["inlineSource"] {
  if (
    files.length > INLINE_SOURCE_MAX_FILES ||
    files.reduce((total, file) => total + file.bytes.byteLength, 0) > INLINE_SOURCE_MAX_BYTES
  )
    return null;
  return Object.freeze({
    files: Object.freeze(
      files.map(({ path, bytes }) =>
        Object.freeze({
          path,
          source: UTF8.decode(bytes),
        }),
      ),
    ),
  });
}

/**
 * Project the one coherent accepted source snapshot and its exact retained
 * publication into ordinary prompt data. It reads no source beyond the snapshot; the app settings
 * are `app.update`'s own read of it (`readAppSettingsV1`).
 */
export function composeProjectAgentAttachmentFacts(
  input: ComposeProjectAgentAttachmentFactsInput,
): AgentPromptProjectFacts {
  const sourceHead = input.source.snapshot.head;
  const publicationHead = input.publication?.acceptedHead;
  if (
    publicationHead !== undefined &&
    (sourceHead.sessionId !== publicationHead.sessionId ||
      sourceHead.walEpoch !== publicationHead.walEpoch ||
      sourceHead.seq !== publicationHead.seq ||
      sourceHead.projectId !== publicationHead.projectId)
  ) {
    throw new TypeError("project attachment source and publication name different accepted heads");
  }

  const accepted = [...input.source.files]
    .map((file) => {
      const bytes = Uint8Array.from(file.bytes);
      return Object.freeze({
        path: file.path,
        bytes,
      });
    })
    .sort(comparePaths);
  for (let index = 1; index < accepted.length; index += 1) {
    if (accepted[index - 1]!.path === accepted[index]!.path) {
      throw new TypeError(
        `project attachment source repeats path ${JSON.stringify(accepted[index]!.path)}`,
      );
    }
  }

  let client: AgentPromptProjectFacts["client"] = null;
  if (input.clientEnabled) {
    const acceptedNorm = input.acceptedNorm;
    if (acceptedNorm === undefined && input.heldStart === undefined)
      throw new TypeError("project attachment client facts need the accepted snapshot's NF");
    const publication = input.publication;
    let entryPath: string | null = null;
    let importedStylesheetPaths: string[] = [];
    const acceptedPaths = new Set(accepted.map((file) => file.path));
    if (publication !== null) {
      const selectedEntries = [...publication.stylesheetGraph.selectedEntries];
      if (
        new Set(selectedEntries).size !== selectedEntries.length ||
        selectedEntries.some(
          (path, index) =>
            (!acceptedPaths.has(path) && path !== INTERNAL_CSS_ENTRY_PATH) ||
            (index > 0 && selectedEntries[index - 1]! >= path),
        )
      ) {
        throw new TypeError(
          "project attachment publication stylesheet roots are not canonical selected style inputs",
        );
      }
      importedStylesheetPaths = selectedEntries.filter((path) => acceptedPaths.has(path));
      if (!acceptedPaths.has(publication.carrier.path)) {
        throw new TypeError("project attachment publication entry is not accepted source");
      }
      entryPath = publication.carrier.path;
    }
    client = Object.freeze({
      // The release check holds the installed Solid to the release's.
      solidVersion: RELEASE_DIRECT_PACKAGES["solid-js"]!,
      entryPath,
      importedStylesheetPaths: Object.freeze(importedStylesheetPaths),
      // The settings read decodes only the files it reads: the app config and the stylesheets.
      ...(acceptedNorm === undefined
        ? {}
        : {
            app: readAppSettingsV1(
              accepted
                .filter((file) => file.path === APP_CONFIG_PATH_V1 || file.path.endsWith(".css"))
                .map((file) => ({ path: file.path, source: UTF8.decode(file.bytes) })),
              acceptedNorm,
            ),
          }),
    });
  }

  const noAccess = input.noAccessCollections;
  return Object.freeze({
    acceptedHead: projectAuthoringHeadV2(input.source.snapshot.head),
    client,
    inlineSource: inlineSource(accepted),
    ...(input.workingDraft === undefined ? {} : { workingDraft: input.workingDraft }),
    ...(input.heldStart === undefined
      ? {}
      : {
          heldStart: Object.freeze({
            rows: Object.freeze(input.heldStart.rows.map((row) => Object.freeze({ ...row }))),
          }),
        }),
    ...(input.routing === undefined
      ? {}
      : {
          routing: Object.freeze({
            directory: input.routing.directory,
            pages: input.routing.pages,
          }),
        }),
    ...(noAccess === undefined || noAccess.names.length === 0
      ? {}
      : {
          noAccessCollections: Object.freeze({
            names: Object.freeze([...noAccess.names]),
            omitted: noAccess.omitted,
          }),
        }),
  });
}
