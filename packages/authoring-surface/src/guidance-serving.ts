/**
 * Protocol-neutral guidance composition.
 *
 * Adapters snapshot their source projections into topic records. Composition
 * then owns the advertised roster, exact topic/section dispatch, response
 * version, and KST_GUIDANCE_TOPIC_NOT_FOUND misses. It selects no project-service policy.
 */
import type { SolidCatalogProjection } from "@karst/catalog/solid-knowledge";
import type { FeatureFlags } from "@karst/app-host/feature-flags";

import {
  unknownSectionDiagnostic,
  unknownTopicDiagnostic,
  type WireDiagnostic,
} from "./diagnostics";
import {
  guidanceDeploymentPosture,
  type GuidanceDeploymentPosture,
  type ServingProjection,
} from "./serving";

export const GUIDANCE_COMPOSITION_FAILURES = Object.freeze([
  "duplicate-topic",
  "duplicate-section",
  "adapter-inconsistent",
] as const);

export type GuidanceCompositionFailure = (typeof GUIDANCE_COMPOSITION_FAILURES)[number];

export class GuidanceCompositionError extends Error {
  constructor(
    readonly failure: GuidanceCompositionFailure,
    readonly adapterId: string,
    readonly subject: string,
  ) {
    super(
      `guidance-composition: ${failure}: ${JSON.stringify(subject)} from ${JSON.stringify(adapterId)}`,
    );
    this.name = "GuidanceCompositionError";
    Object.freeze(this);
  }
}

export interface GuidanceSectionSource {
  readonly name: string;
  /** A function renders the text on first request; composition memoizes it. */
  readonly text: string | (() => string);
  /** Aliases resolve exactly but do not widen the advertised repair roster. */
  readonly advertised?: boolean;
}

export interface GuidanceTopicSource {
  readonly topic: string;
  readonly purpose?: string;
  readonly version: string;
  readonly text: string;
  readonly sections: readonly GuidanceSectionSource[];
  /** The section a read naming none answers with, when `text` is too long to read at once. */
  readonly overviewSection?: string;
  /** Preserve source-specific repair choices after an exact section miss. */
  readonly availableForUnknownSection?: (section: string) => readonly string[];
  readonly posture?: FeatureFlags;
}

/** One source projection adapted into protocol-neutral topic records. */
export interface GuidanceProjectionAdapter {
  readonly id: string;
  readonly topics: readonly GuidanceTopicSource[];
  /** Topics this deployment withholds, which a miss naming their subject points to. */
  readonly hidden?: readonly HiddenGuidanceTopic[];
}

/**
 * A withheld topic: the words of a request that certainly name its subject, and the sentence a
 * miss naming them carries (what the topic covers and what serves it).
 */
export interface HiddenGuidanceTopic {
  readonly topic: string;
  readonly names: RegExp;
  readonly sentence: string;
}

/** The `auth` topic, withheld while accounts are off. `author` and `accounting` name no sign-in. */
const HIDDEN_AUTH_TOPIC: HiddenGuidanceTopic = Object.freeze({
  topic: "auth",
  names:
    /\b(?:auth(?:entication|orization|orisation)?|sign[- ]?(?:in|up)|signin|signup|log[- ]?in|logins?|passwords?|oauth|accounts)\b/iu,
  sentence:
    "Topic auth covers sign-in and accounts; it is hidden because accounts are off. Accounts need `auth.enabled: true` in karst.config.json and a restart, which only the user can make.",
});

export interface GuidanceTopicAdvertisement {
  readonly topic: string;
  readonly purpose?: string;
  readonly sections: readonly string[];
}

export type ServedGuidance =
  | {
      readonly text: string;
      readonly version: string;
      readonly posture?: GuidanceDeploymentPosture;
    }
  | { readonly diagnostic: WireDiagnostic };

/** Immutable composed guidance surface consumed by one future Agent composition. */
export interface GuidanceServing {
  readonly topics: readonly GuidanceTopicAdvertisement[];
  readonly topicNames: readonly string[];
  serve(topic: string, section?: string): ServedGuidance;
}

interface ComposedTopic {
  readonly source: GuidanceTopicSource;
  readonly sections: ReadonlyMap<string, () => string>;
  readonly advertisedSections: readonly string[];
}

function freezePosture(posture: FeatureFlags | undefined): FeatureFlags | undefined {
  return posture === undefined ? undefined : Object.freeze({ ...posture });
}

function memoizedText(text: string | (() => string)): () => string {
  if (typeof text === "string") return () => text;
  let rendered: string | undefined;
  return () => (rendered ??= text());
}

function snapshotTopic(adapterId: string, source: GuidanceTopicSource): ComposedTopic {
  const sections = new Map<string, () => string>();
  const advertised: string[] = [];
  for (const section of source.sections) {
    if (sections.has(section.name)) {
      throw new GuidanceCompositionError(
        "duplicate-section",
        adapterId,
        `${source.topic}/${section.name}`,
      );
    }
    sections.set(section.name, memoizedText(section.text));
    if (section.advertised !== false) advertised.push(section.name);
  }
  const snapshot = Object.freeze({
    topic: source.topic,
    ...(source.purpose === undefined ? {} : { purpose: source.purpose }),
    version: source.version,
    text: source.text,
    sections: Object.freeze(source.sections.map((section) => Object.freeze({ ...section }))),
    ...(source.overviewSection === undefined ? {} : { overviewSection: source.overviewSection }),
    ...(source.availableForUnknownSection === undefined
      ? {}
      : { availableForUnknownSection: source.availableForUnknownSection }),
    ...(source.posture === undefined ? {} : { posture: freezePosture(source.posture) }),
  });
  return Object.freeze({
    source: snapshot,
    sections,
    advertisedSections: Object.freeze([...new Set(advertised)].sort()),
  });
}

function response(topic: ComposedTopic, text: string): ServedGuidance {
  return topic.source.posture === undefined
    ? { text, version: topic.source.version }
    : {
        text,
        version: topic.source.version,
        posture: guidanceDeploymentPosture(topic.source.posture),
      };
}

function uniquelyTeachingTopic(
  requested: string,
  topics: ReadonlyMap<string, ComposedTopic>,
): string | undefined {
  let found: string | undefined;
  for (const [name, topic] of topics) {
    const teaches =
      topic.source.text.includes(requested) ||
      [...topic.sections.values()].some((text) => text().includes(requested));
    if (!teaches) continue;
    if (found !== undefined) return undefined;
    found = name;
  }
  return found;
}

/**
 * Compose adapters exactly once into one immutable lookup surface. Topic and
 * section names are exact strings; no prefix or fuzzy fallback exists here.
 */
export function composeGuidanceServing(
  adapters: readonly GuidanceProjectionAdapter[],
): GuidanceServing {
  const byTopic = new Map<string, ComposedTopic>();
  const owner = new Map<string, string>();
  for (const adapter of adapters) {
    for (const topic of adapter.topics) {
      const previous = owner.get(topic.topic);
      if (previous !== undefined) {
        throw new GuidanceCompositionError(
          "duplicate-topic",
          `${previous}, ${adapter.id}`,
          topic.topic,
        );
      }
      owner.set(topic.topic, adapter.id);
      byTopic.set(topic.topic, snapshotTopic(adapter.id, topic));
    }
  }

  const hidden = adapters.flatMap((adapter) => adapter.hidden ?? []);
  /** A miss whose request names a hidden topic's subject says that topic exists and what serves it. */
  const pointed = (diagnostic: WireDiagnostic, ...requests: string[]): WireDiagnostic => {
    const topic = hidden.find((row) => requests.some((request) => row.names.test(request)));
    return topic === undefined
      ? diagnostic
      : {
          ...diagnostic,
          message: `${diagnostic.message}. ${topic.sentence}`,
          repair: {
            ...diagnostic.repair!,
            params: { ...diagnostic.repair!.params, hidden: topic.topic },
          },
        };
  };
  const topicNames = Object.freeze([...byTopic.keys()].sort());
  const topics = Object.freeze(
    topicNames.map((name) => {
      const topic = byTopic.get(name)!;
      return Object.freeze({
        topic: name,
        ...(topic.source.purpose === undefined ? {} : { purpose: topic.source.purpose }),
        sections: topic.advertisedSections,
      });
    }),
  );

  return Object.freeze({
    topics,
    topicNames,
    serve(topic: string, section?: string): ServedGuidance {
      const selected = byTopic.get(topic);
      if (selected === undefined) {
        return {
          diagnostic: pointed(
            unknownTopicDiagnostic(topic, topicNames, uniquelyTeachingTopic(topic, byTopic)),
            topic,
            ...(section === undefined ? [] : [section]),
          ),
        };
      }
      const wanted = section ?? selected.source.overviewSection;
      if (wanted === undefined) return response(selected, selected.source.text);
      const text = selected.sections.get(
        requestedSection(
          selected.sections,
          wanted,
          selected.source.availableForUnknownSection === undefined,
        ),
      )?.();
      if (text === undefined) {
        const available =
          selected.source.availableForUnknownSection?.(wanted) ?? selected.advertisedSections;
        return { diagnostic: pointed(unknownSectionDiagnostic(wanted, available), wanted) };
      }
      return response(selected, text);
    },
  });
}

/**
 * The section a request means. Agents compose names from the prompt's lists, as in
 * `State: Signals & memos`, `visual direction` or `component/formisch`, and each miss costs a call.
 * Serving one of those gives what was asked for. A request naming two sections, such as
 * `Layout, Images` or `Effects; Stores`, stays a miss: serving one would silently drop the other.
 */
function requestedSection(
  sections: ReadonlyMap<string, unknown>,
  request: string,
  composedNames: boolean,
): string {
  if (sections.has(request)) return request;
  const family = request.startsWith("component/") && `family/${request.slice(10)}`;
  if (family !== false && sections.has(family)) return family;
  // A source with its own repair choices answers a loose name with them, such as `dialog`.
  if (!composedNames || request.includes(";")) return request;
  const wanted = request.toLowerCase();
  const names = [...sections.keys()];
  const lower = new Set(names.map((name) => name.toLowerCase()));
  const matches = names.filter((name) => {
    const candidate = name.toLowerCase();
    if (candidate === wanted) return true;
    if (!wanted.endsWith(candidate)) return false;
    const heading = wanted.slice(0, -candidate.length);
    const separated = heading.endsWith(": ") || heading.endsWith(", ");
    return separated && !lower.has(heading.slice(0, -2));
  });
  return matches.length === 1 ? matches[0]! : request;
}

function purposeOf(topic: string, text: string): string | undefined {
  const heading = text.split("\n").find((line) => line.trim().length > 0) ?? "";
  const prefix = `# ${topic} — `;
  if (!heading.startsWith(prefix)) return undefined;
  const purpose = heading.slice(prefix.length).trim();
  return purpose.length === 0 ? undefined : purpose;
}

/** Adapter for the existing capability-filtered generated guidance projection. */
export function generatedGuidanceProjectionAdapter(
  projection: ServingProjection,
): GuidanceProjectionAdapter {
  const topics = projection.topicNames.map((topic) => {
    const selected = projection.topics.get(topic);
    if (selected === undefined) {
      throw new GuidanceCompositionError("adapter-inconsistent", "generated-guidance", topic);
    }
    const purpose = purposeOf(topic, selected.text);
    return Object.freeze({
      topic,
      ...(purpose === undefined ? {} : { purpose }),
      version: projection.version,
      text: selected.text,
      sections: Object.freeze(
        selected.sections.map((section) =>
          Object.freeze({
            name: section.heading,
            text: section.text,
          }),
        ),
      ),
      ...(projection.posture === undefined ? {} : { posture: projection.posture }),
    });
  });
  // The corpus always holds `auth`; a posture with accounts off withholds it.
  const authHidden = projection.posture?.authEnabled === false && !projection.topics.has("auth");
  return Object.freeze({
    id: `generated-guidance:${projection.version}`,
    topics: Object.freeze(topics),
    ...(authHidden ? { hidden: Object.freeze([HIDDEN_AUTH_TOPIC]) } : {}),
  });
}

function catalogResult(projection: SolidCatalogProjection, section: string | undefined): string {
  const result = projection.guidance(section);
  if (result.ok) return result.text;
  throw new GuidanceCompositionError(
    "adapter-inconsistent",
    `catalog-knowledge:${projection.id}`,
    section ?? "<index>",
  );
}

function catalogRepairRoster(
  projection: SolidCatalogProjection,
  section: string,
): readonly string[] {
  const result = projection.guidance(section);
  if (result.ok || result.reason === "disabled") {
    throw new GuidanceCompositionError(
      "adapter-inconsistent",
      `catalog-knowledge:${projection.id}`,
      section,
    );
  }
  const available = result.reason === "ambiguous" ? result.candidates : result.available;
  if (available === undefined) {
    throw new GuidanceCompositionError(
      "adapter-inconsistent",
      `catalog-knowledge:${projection.id}`,
      section,
    );
  }
  return available;
}

/**
 * Adapter for one caller-selected catalog projection. A disabled retrieval
 * policy advertises no topic; this module does not invent or select a default.
 */
export function catalogKnowledgeProjectionAdapter(
  projection: SolidCatalogProjection,
  /** The short directory section: what a read naming no section gets instead of the 47 KB index. */
  directory?: () => string,
): GuidanceProjectionAdapter {
  const root = projection.guidance();
  if (!root.ok && root.reason === "disabled") {
    return Object.freeze({
      id: `catalog-knowledge:${projection.id}`,
      topics: Object.freeze([]),
    });
  }
  if (!root.ok) {
    throw new GuidanceCompositionError(
      "adapter-inconsistent",
      `catalog-knowledge:${projection.id}`,
      "<index>",
    );
  }
  const index = root.text;

  const sections: GuidanceSectionSource[] =
    directory === undefined ? [] : [Object.freeze({ name: "directory", text: directory })];
  const canonicalNames = [
    ...projection.served.entries.map((entry) => entry.id),
    ...projection.served.entries
      .filter(
        (entry) =>
          entry.kind === "family" || entry.kind === "component" || entry.kind === "utility",
      )
      .map((entry) => `${entry.id}/full`),
  ];
  // Sections render on first request: about 600 of them take 50-100 ms at every start. The
  // generated knowledge resolves every section (catalog guidance tests), so a request-time
  // refusal means a broken build and still throws adapter-inconsistent.
  for (const name of [...new Set(canonicalNames)].sort()) {
    sections.push(Object.freeze({ name, text: () => catalogResult(projection, name) }));
  }

  const exportNames = [
    ...projection.served.runtime.components.map((row) => row.exportName),
    ...projection.served.runtime.utilities.map((row) => row.exportName),
  ];
  for (const name of [...new Set(exportNames)].sort()) {
    if (canonicalNames.includes(name)) continue;
    sections.push(
      Object.freeze({ name, text: () => catalogResult(projection, name), advertised: false }),
    );
  }
  for (const name of projection.copySections) {
    sections.push(
      Object.freeze({ name, text: () => catalogResult(projection, name), advertised: false }),
    );
  }

  return Object.freeze({
    id: `catalog-knowledge:${projection.id}`,
    topics: Object.freeze([
      Object.freeze({
        topic: "catalog",
        purpose: "Solid components, utilities, families, and authoring patterns",
        version: projection.id,
        text: index,
        sections: Object.freeze(sections),
        ...(directory === undefined ? {} : { overviewSection: "directory" }),
        availableForUnknownSection: (section: string) => catalogRepairRoster(projection, section),
      }),
    ]),
  });
}
