/**
 * A source target observation as it crosses the boundary. Its semantic facts cross as
 * `crossSourceFactsV1` gives them: the roster as atlas's carrier, which serving decodes against
 * the roster it last decoded for the observation's target (`knownRostersV1`), one task per part it
 * decodes, and the facts in roster row order, which serving binds to the decoded roster. A carrier
 * or facts that refuse reject the observation.
 *
 * Their NormFiles (`semantic.modules[].file`) carry their authenticated source text,
 * their issue record and their NF as data, and the receiver issues each again. A structured clone
 * would keep the fields but not the file's identity, by which its source text and span table are
 * known, so a cloned file reads as reconstructed (an element preview loses its source spacing).
 * A file normalization did not issue crosses as a clone, as it is.
 *
 * Serving keeps the file it last issued at each path. A crossed file whose verified NF, source
 * text, issue record and import manifest all equal that file's inputs is that file: issuing it
 * again from equal inputs gives an equal file. Every newly issued file ends its task, so the first
 * observation of a process, which issues every module, does not hold the thread for all of them.
 */
import { authoredSiteRosterDecodeStepsV1, type SourceAuthoredSiteRosterV1 } from "@karst/atlas";
import {
  crossSourceFactsV1,
  receiveSourceFactsV1,
  type CrossedSourceFactsV1,
  type SourceFactsV1,
} from "@karst/authoring-surface/source-facts";
import type { SourceTargetV1 } from "@karst/authoring-surface/source-target-contract";
import { workCount } from "@karst/crypto/work";
import { decodeRetainedNfModule, encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import {
  authenticatedAuthoredSourceTextOf,
  issuedNormalizationOfV1,
  restoreNormalizedFileV1,
  type IssuedNormalizationV1,
  type NormFile,
} from "@karst/nf-transform/nf-model";

/** An issued NormFile as data. */
interface CrossedNormFileV1 {
  readonly crossed: "norm-file";
  readonly nfId: string;
  readonly nf: Uint8Array;
  readonly source: string;
  readonly issued: IssuedNormalizationV1;
  readonly imports: NormFile["imports"];
}

type Crossed = {
  readonly target: SourceTargetV1;
  readonly semantic?: CrossedSourceFactsV1<NormFile | CrossedNormFileV1>;
};

/** The targets a known roster is kept for. */
const KNOWN_TARGETS = 4;

/**
 * The roster serving last decoded for each of the last 4 targets an observation named, which the
 * next observation's carrier is decoded against. One per boundary connection. The target only
 * selects a roster to reuse parts from: a part is reused only when its bytes equal a decoded one's.
 */
export interface KnownRostersV1 {
  get(target: SourceTargetV1): SourceAuthoredSiteRosterV1 | undefined;
  /** Keeps `roster` for `target`, most recent; the least recently kept target beyond 4 is dropped. */
  set(target: SourceTargetV1, roster: SourceAuthoredSiteRosterV1): void;
}

export function knownRostersV1(): KnownRostersV1 {
  const rosters = new Map<string, SourceAuthoredSiteRosterV1>();
  const keyOf = (target: SourceTargetV1) =>
    target.kind === "program" ? `program:${target.programId}` : "project";
  return {
    get: (target) => rosters.get(keyOf(target)),
    set(target, roster) {
      const key = keyOf(target);
      rosters.delete(key);
      rosters.set(key, roster);
      if (rosters.size > KNOWN_TARGETS) rosters.delete(rosters.keys().next().value!);
    },
  };
}

function crossFile(file: NormFile): NormFile | CrossedNormFileV1 {
  const issued = issuedNormalizationOfV1(file);
  const source = authenticatedAuthoredSourceTextOf(file);
  if (issued === undefined || source === null) return file;
  return {
    crossed: "norm-file",
    nfId: file.nf.id,
    nf: encodeRetainedNfModule(file.nf),
    source,
    issued,
    imports: file.imports,
  };
}

/** Structural equality of structured-clone data: arrays, plain objects and primitives. */
function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null)
    return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let at = 0; at < left.length; at += 1) if (!sameData(left[at], right[at])) return false;
    return true;
  }
  if (Array.isArray(right)) return false;
  let keys = 0;
  for (const key in left) {
    if (
      !Object.hasOwn(right, key) ||
      !sameData((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
    )
      return false;
    keys += 1;
  }
  for (const _key in right) keys -= 1;
  return keys === 0;
}

/** The file serving last issued at each path, with the crossed inputs it was issued from. */
const issuedAt = new Map<
  string,
  Pick<CrossedNormFileV1, "source" | "issued" | "imports"> & { readonly file: NormFile }
>();

/** The NormFile a crossed `file` stands for, and whether it was issued now. */
function receiveFile(file: NormFile | CrossedNormFileV1): {
  readonly file: NormFile;
  readonly issued: boolean;
} {
  if (!("crossed" in file)) return { file, issued: false };
  // Verified against its id on every crossing; its own cache answers bytes it verified before.
  const nf = decodeRetainedNfModule(file.nf, file.nfId);
  const prior = issuedAt.get(file.issued.path);
  if (
    prior !== undefined &&
    prior.file.nf.id === nf.id &&
    prior.source === file.source &&
    sameData(prior.imports, file.imports) &&
    sameData(prior.issued, file.issued)
  )
    return { file: prior.file, issued: false };
  workCount("project-service.observation-crossing.files-issued");
  const issued = restoreNormalizedFileV1(nf, file.source, file.issued, file.imports);
  issuedAt.set(file.issued.path, {
    source: file.source,
    issued: file.issued,
    imports: file.imports,
    file: issued,
  });
  return { file: issued, issued: true };
}

const nextTask = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Authoring's side: the observation with its facts crossed and each issued NormFile as data. */
export function crossObservationV1<T>(observed: T): T {
  const { semantic } = observed as { readonly semantic?: SourceFactsV1 };
  if (semantic === undefined) return observed;
  const crossed = crossSourceFactsV1(semantic);
  return {
    ...observed,
    semantic: {
      ...crossed,
      modules: crossed.modules.map((module) => ({ ...module, file: crossFile(module.file) })),
    },
  };
}

/**
 * Serving's side: the observation with its roster decoded against `known`'s for its target (cold
 * without `known`), each crossed NormFile issued again or reused, and its facts bound to the
 * roster. Throws when the carrier, a file or the facts refuse.
 */
export async function receiveObservationV1<T>(observed: T, known?: KnownRostersV1): Promise<T> {
  const { target, semantic } = observed as Crossed;
  if (semantic === undefined) return observed;
  const steps = authoredSiteRosterDecodeStepsV1(semantic.roster, known?.get(target));
  let roster: SourceAuthoredSiteRosterV1;
  for (;;) {
    const step = steps.next();
    if (step.done === true) {
      roster = step.value;
      break;
    }
    await nextTask();
  }
  known?.set(target, roster);
  const modules: CrossedSourceFactsV1["modules"][number][] = [];
  for (const module of semantic.modules) {
    const received = receiveFile(module.file);
    modules.push({ ...module, file: received.file });
    if (received.issued) await nextTask();
  }
  // Reused files, the facts and the caller's continuation each get a task of their own: the
  // caller resumes in a microtask, so without these its synchronous work extends this task.
  await nextTask();
  const facts = receiveSourceFactsV1({ ...semantic, modules }, roster);
  await nextTask();
  return { ...observed, semantic: facts };
}
