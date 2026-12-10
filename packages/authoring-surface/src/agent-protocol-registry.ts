/**
 * Static protocol and instruction-set registries.
 *
 * Construction rejects duplicate identities. Resolution refuses unknown names,
 * rejects a duplicate requested population, and returns a lexicographic
 * population (protocols) or the set composed for a selection (instruction options)
 * independent of insertion or request order. This module registers
 * no production protocol or instruction set.
 */

import type { PromptFragment, PromptInstructionsV1 } from "./prompt-fragment";
import type {
  InstructionOptionGroupV1,
  InstructionOptionV1,
  PromptFragmentTable,
} from "./prompt-fragments.gen";
import { DEFAULT_GUIDANCE_SET, includedGuidanceV1, type GuidanceSet } from "./serving";

import type { ProtocolHost } from "./final-protocol-host.js";
import type { AdvertisedToolSpecV1, ToolSurface } from "./final-authoring-surface.js";
import {
  ownSourceMutationRegistrationV1,
  type SourceMutationRegistrationV1,
} from "./source-authoring-contract.js";

export type { ProtocolHost, ProtocolHostMutationCompletion } from "./final-protocol-host.js";
export type { InstructionOptionGroupV1, InstructionOptionV1 } from "./prompt-fragments.gen";

export const AGENT_PROTOCOL_REGISTRY_FAILURES = Object.freeze([
  "duplicate-identity",
  "unknown-identity",
  "empty-population",
  "invalid-identity",
  "invalid-definition",
] as const);

export type AgentProtocolRegistryFailure = (typeof AGENT_PROTOCOL_REGISTRY_FAILURES)[number];

export class AgentProtocolRegistryError extends Error {
  constructor(
    readonly code: AgentProtocolRegistryFailure,
    message: string,
    /** The identity an `unknown-identity` refusal of an instruction selection names. */
    readonly identity?: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "AgentProtocolRegistryError";
  }
}

export interface AgentProtocolDefinition<Id extends string = string> {
  readonly id: Id;
  readonly toolSpecs: readonly AdvertisedToolSpecV1[];
  readonly sourceMutation?: SourceMutationRegistrationV1;
  createSurface(host: ProtocolHost): ToolSurface;
}

/**
 * A registered instruction set: the default prompt with a selection of instruction options
 * (`prompts/variants/<id>/prompt.md`) composed onto it, as `prompt-fragments.gen.ts`
 * `INSTRUCTION_SETS` compiles it. `selection` is its option ids sorted, `[]` for the default prompt.
 * The prompt compiler renders every prompt file section from its `fragments` in its `sectionOrder`;
 * `get_guidance` serves its `guidance` (`INSTRUCTION_SET_GUIDANCE`), the default corpus when absent.
 */
export interface InstructionSetDefinition extends PromptInstructionsV1 {
  readonly selection: readonly string[];
  readonly guidance?: GuidanceSet;
}

/** What an instruction set registry holds: its options, their groups and every composed set. */
export interface InstructionSetRegistryInput {
  readonly options: readonly InstructionOptionV1[];
  readonly groups?: readonly InstructionOptionGroupV1[];
  readonly sets: readonly InstructionSetDefinition[];
}

export interface ResolvedProtocolPopulation {
  readonly ids: readonly string[];
  readonly definitions: readonly AgentProtocolDefinition[];
}

export interface AgentProtocolRegistry {
  readonly ids: readonly string[];
  definition(id: string): AgentProtocolDefinition;
  resolve(ids: readonly string[]): ResolvedProtocolPopulation;
}

export interface InstructionSetRegistry {
  /** Each option, by id: what pickers list. */
  readonly options: readonly InstructionOptionV1[];
  /** Each pick-one group of options. */
  readonly groups: readonly InstructionOptionGroupV1[];
  /**
   * The set composed from `selection`, in any order. Refuses (`unknown-identity`, naming the id) an
   * unknown or repeated option, two options of one group, and a selection no set was registered
   * for.
   */
  resolve(selection: readonly string[]): InstructionSetDefinition;
}

const PROTOCOL_DEFINITION_KEYS: ReadonlySet<string> = new Set([
  "id",
  "toolSpecs",
  "createSurface",
  "sourceMutation",
]);

const ADVERTISED_TOOL_SPEC_KEYS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "inputSchema",
  "outputSchema",
  "privateBridgeMetadata",
]);

const INSTRUCTION_SET_KEYS: ReadonlySet<string> = new Set([
  "selection",
  "fragments",
  "sectionOrder",
  "guidance",
]);

function assertIdentity(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AgentProtocolRegistryError(
      "invalid-identity",
      `${what} identity must be a non-empty string`,
    );
  }
  return value;
}

function canonicalOrder(ids: readonly string[]): string[] {
  return ids.slice().sort();
}

function rejectUnknownKeys(
  value: object,
  allowed: ReadonlySet<string>,
  fail: (key: string) => never,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(key);
  }
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return Object.freeze(value);
}

function invalidDefinition(message: string): never {
  throw new AgentProtocolRegistryError("invalid-definition", message);
}

function cloneAndFreezeInputSchema(
  value: unknown,
  protocolId: string,
  index: number,
  field = "inputSchema",
): object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalidDefinition(`protocol "${protocolId}" toolSpecs[${index}].${field} must be an object`);
  }
  let cloned: object;
  try {
    cloned = structuredClone(value);
  } catch {
    invalidDefinition(
      `protocol "${protocolId}" toolSpecs[${index}].${field} must be structured-cloneable`,
    );
  }
  return deepFreeze(cloned);
}

function freezeAdvertisedToolSpec(
  spec: unknown,
  protocolId: string,
  index: number,
): AdvertisedToolSpecV1 {
  if (spec === null || typeof spec !== "object") {
    invalidDefinition(`protocol "${protocolId}" toolSpecs[${index}] must be an object`);
  }
  rejectUnknownKeys(spec, ADVERTISED_TOOL_SPEC_KEYS, (key) =>
    invalidDefinition(
      `protocol "${protocolId}" toolSpecs[${index}] includes forbidden field "${key}"`,
    ),
  );
  const record = spec as {
    name?: unknown;
    description?: unknown;
    inputSchema?: unknown;
    outputSchema?: unknown;
    privateBridgeMetadata?: unknown;
  };
  if (typeof record.name !== "string" || record.name.length === 0) {
    invalidDefinition(
      `protocol "${protocolId}" toolSpecs[${index}].name must be a non-empty string`,
    );
  }
  if (typeof record.description !== "string") {
    invalidDefinition(`protocol "${protocolId}" toolSpecs[${index}].description must be a string`);
  }
  if (
    record.privateBridgeMetadata !== undefined &&
    (record.privateBridgeMetadata === null ||
      typeof record.privateBridgeMetadata !== "object" ||
      Array.isArray(record.privateBridgeMetadata))
  ) {
    invalidDefinition(
      `protocol "${protocolId}" toolSpecs[${index}].privateBridgeMetadata must be an object`,
    );
  }
  let privateBridgeMetadata: Readonly<Record<string, unknown>> | undefined;
  try {
    privateBridgeMetadata =
      record.privateBridgeMetadata === undefined
        ? undefined
        : (deepFreeze(structuredClone(record.privateBridgeMetadata)) as Readonly<
            Record<string, unknown>
          >);
  } catch {
    invalidDefinition(
      `protocol "${protocolId}" toolSpecs[${index}].privateBridgeMetadata must be structured-cloneable`,
    );
  }
  return Object.freeze({
    name: record.name,
    description: record.description,
    inputSchema: cloneAndFreezeInputSchema(record.inputSchema, protocolId, index),
    ...(record.outputSchema === undefined
      ? {}
      : {
          outputSchema: cloneAndFreezeInputSchema(
            record.outputSchema,
            protocolId,
            index,
            "outputSchema",
          ),
        }),
    ...(privateBridgeMetadata === undefined ? {} : { privateBridgeMetadata }),
  });
}

function freezeProtocolDefinition(entry: AgentProtocolDefinition): AgentProtocolDefinition {
  if (entry === null || typeof entry !== "object") {
    invalidDefinition("protocol definition must be an object");
  }
  const id = assertIdentity(entry.id, "protocol");
  rejectUnknownKeys(entry, PROTOCOL_DEFINITION_KEYS, (key) =>
    invalidDefinition(`protocol "${id}" includes forbidden field "${key}"`),
  );
  if (!Array.isArray(entry.toolSpecs)) {
    invalidDefinition(`protocol "${id}" toolSpecs must be an array`);
  }
  if (typeof entry.createSurface !== "function") {
    invalidDefinition(`protocol "${id}" createSurface must be a function`);
  }
  let sourceMutation: SourceMutationRegistrationV1 | undefined;
  try {
    sourceMutation =
      entry.sourceMutation === undefined
        ? undefined
        : ownSourceMutationRegistrationV1(entry.sourceMutation);
  } catch (error) {
    invalidDefinition(`protocol "${id}" source mutation is invalid: ${String(error)}`);
  }
  const specs = entry.toolSpecs.map((spec, index) => freezeAdvertisedToolSpec(spec, id, index));
  if (
    sourceMutation !== undefined &&
    specs.filter((spec) => spec.name === sourceMutation.toolName).length !== 1
  ) {
    invalidDefinition(`protocol "${id}" source mutation must name exactly one advertised tool`);
  }
  return Object.freeze({
    id,
    toolSpecs: Object.freeze(specs),
    ...(sourceMutation === undefined ? {} : { sourceMutation }),
    createSurface: entry.createSurface,
  });
}

function freezeInstructionSetDefinition(entry: InstructionSetDefinition): InstructionSetDefinition {
  if (entry === null || typeof entry !== "object") {
    invalidDefinition("instruction-set definition must be an object");
  }
  if (
    !Array.isArray(entry.selection) ||
    !entry.selection.every((id) => typeof id === "string" && id.length > 0)
  )
    invalidDefinition("instruction-set selection must be a list of option ids");
  const name = JSON.stringify(entry.selection);
  rejectUnknownKeys(entry, INSTRUCTION_SET_KEYS, (key) =>
    invalidDefinition(`instruction set ${name} includes forbidden field "${key}"`),
  );
  for (const field of ["fragments", "sectionOrder"] as const) {
    if (entry[field] === null || typeof entry[field] !== "object") {
      invalidDefinition(`instruction set ${name} ${field} must be an object`);
    }
  }
  if (
    entry.guidance !== undefined &&
    (entry.guidance === null || typeof entry.guidance !== "object")
  )
    invalidDefinition(`instruction set ${name} guidance must be an object`);
  return Object.freeze({
    selection: Object.freeze([...entry.selection]),
    fragments: withIncludes(name, entry.fragments, entry.guidance ?? DEFAULT_GUIDANCE_SET),
    sectionOrder: entry.sectionOrder,
    ...(entry.guidance === undefined ? {} : { guidance: entry.guidance }),
  });
}

/**
 * Registered `set` as a conversation with the photo tools reads it: the same set on its guidance's
 * `photoTools`, its includes filled from that. `set` itself when that guidance has none.
 */
export function photoToolsInstructionSet(set: InstructionSetDefinition): InstructionSetDefinition {
  const guidance = (set.guidance ?? DEFAULT_GUIDANCE_SET).photoTools;
  return guidance === undefined
    ? set
    : Object.freeze({
        ...set,
        fragments: withIncludes(JSON.stringify(set.selection), set.fragments, guidance),
        guidance,
      });
}

/**
 * `fragments` with each include paragraph's text filled from `guidance`, when the set is registered
 * ({@link photoToolsInstructionSet} fills it again); a table without one is returned as is.
 */
function withIncludes(
  name: string,
  fragments: PromptFragmentTable,
  guidance: GuidanceSet,
): PromptFragmentTable {
  let expanded: Record<string, PromptFragment> | undefined;
  for (const [section, paragraphs] of Object.entries(fragments)) {
    if (!paragraphs.some((paragraph) => paragraph.include !== undefined)) continue;
    expanded ??= { ...fragments };
    expanded[section] = Object.freeze(
      paragraphs.map((paragraph) => {
        const include = paragraph.include;
        if (include === undefined) return paragraph;
        try {
          return Object.freeze({
            ...paragraph,
            text: includedGuidanceV1(guidance, include.topic, include.section),
          });
        } catch (error) {
          return invalidDefinition(
            `instruction set ${name} section ${section}: ${(error as Error).message}`,
          );
        }
      }),
    );
  }
  return expanded === undefined ? fragments : Object.freeze(expanded);
}

function collectUnique<T extends { readonly id: string }>(
  entries: readonly T[],
  what: string,
  freeze: (entry: T) => T,
): Map<string, T> {
  const byId = new Map<string, T>();
  for (const entry of entries) {
    const frozen = freeze(entry);
    if (byId.has(frozen.id)) {
      throw new AgentProtocolRegistryError(
        "duplicate-identity",
        `${what} identity "${frozen.id}" is already registered`,
      );
    }
    byId.set(frozen.id, frozen);
  }
  return byId;
}

export function createProtocolRegistry(
  entries: readonly AgentProtocolDefinition[],
): AgentProtocolRegistry {
  const byId = collectUnique(entries, "protocol", freezeProtocolDefinition);
  const ids = Object.freeze(canonicalOrder([...byId.keys()]));

  return Object.freeze({
    ids,
    definition(id: string): AgentProtocolDefinition {
      const identity = assertIdentity(id, "protocol");
      const found = byId.get(identity);
      if (found === undefined) {
        throw new AgentProtocolRegistryError(
          "unknown-identity",
          `protocol identity "${identity}" is not registered`,
        );
      }
      return found;
    },
    resolve(requested: readonly string[]): ResolvedProtocolPopulation {
      if (requested.length === 0) {
        throw new AgentProtocolRegistryError(
          "empty-population",
          "protocol population must be non-empty",
        );
      }
      const seen = new Set<string>();
      for (const raw of requested) {
        const identity = assertIdentity(raw, "protocol");
        if (seen.has(identity)) {
          throw new AgentProtocolRegistryError(
            "duplicate-identity",
            `protocol identity "${identity}" is duplicated in the requested population`,
          );
        }
        seen.add(identity);
        if (!byId.has(identity)) {
          throw new AgentProtocolRegistryError(
            "unknown-identity",
            `protocol identity "${identity}" is not registered`,
          );
        }
      }
      const canonicalIds = Object.freeze(canonicalOrder([...seen]));
      return Object.freeze({
        ids: canonicalIds,
        definitions: Object.freeze(canonicalIds.map((id) => byId.get(id)!)),
      });
    },
  });
}

/**
 * The registry of `input`'s composed sets. Registration refuses (`invalid-definition`) an option
 * naming an undeclared group and a set whose selection is not its options sorted, one per group;
 * (`duplicate-identity`) a repeated option, group or selection.
 */
export function createInstructionSetRegistry(
  input: InstructionSetRegistryInput,
): InstructionSetRegistry {
  const groups = Object.freeze([
    ...collectUnique(input.groups ?? [], "instruction-option group", (group) =>
      deepFreeze(structuredClone(group)),
    ).values(),
  ]);
  const options = collectUnique(input.options, "instruction option", (option) => {
    assertIdentity(option.id, "instruction option");
    if (typeof option.description !== "string")
      invalidDefinition(`instruction option "${option.id}" description must be a string`);
    if (option.group !== undefined && !groups.some((group) => group.id === option.group))
      invalidDefinition(
        `instruction option "${option.id}" names undeclared group "${option.group}"`,
      );
    return Object.freeze({ ...option });
  });
  const canonical = (selection: readonly string[]): string[] => {
    const seen = new Set<string>();
    const grouped = new Map<string, string>();
    for (const raw of selection) {
      const id = assertIdentity(raw, "instruction option");
      const option = options.get(id);
      if (option === undefined)
        throw new AgentProtocolRegistryError(
          "unknown-identity",
          `instruction option "${id}" is not registered`,
          id,
        );
      if (seen.has(id))
        throw new AgentProtocolRegistryError(
          "unknown-identity",
          `instruction option "${id}" is selected twice`,
          id,
        );
      seen.add(id);
      if (option.group === undefined) continue;
      const other = grouped.get(option.group);
      if (other !== undefined) {
        const [first, second] = canonicalOrder([other, id]) as [string, string];
        throw new AgentProtocolRegistryError(
          "unknown-identity",
          `instruction options "${first}" and "${second}" are both in group "${option.group}"; select one`,
          second,
        );
      }
      grouped.set(option.group, id);
    }
    return canonicalOrder([...seen]);
  };
  const sets = new Map<string, InstructionSetDefinition>();
  for (const entry of input.sets) {
    const frozen = freezeInstructionSetDefinition(entry);
    const key = frozen.selection.join("+");
    let ordered: string[];
    try {
      ordered = canonical(frozen.selection);
    } catch (error) {
      return invalidDefinition(`instruction set: ${(error as Error).message}`);
    }
    if (ordered.join("+") !== key)
      invalidDefinition(`instruction set ${JSON.stringify(frozen.selection)} is not in id order`);
    if (sets.has(key))
      throw new AgentProtocolRegistryError(
        "duplicate-identity",
        `instruction set ${JSON.stringify(frozen.selection)} is already registered`,
      );
    sets.set(key, frozen);
  }

  return Object.freeze({
    // Registration order: `INSTRUCTION_OPTIONS` lists the options by id.
    options: Object.freeze([...options.values()]),
    groups,
    resolve(selection: readonly string[]): InstructionSetDefinition {
      if (!Array.isArray(selection))
        throw new AgentProtocolRegistryError(
          "invalid-identity",
          "instruction selection must be a list of option ids",
        );
      const ordered = canonical(selection);
      const found = sets.get(ordered.join("+"));
      if (found === undefined)
        throw new AgentProtocolRegistryError(
          "unknown-identity",
          `instruction set ${JSON.stringify(ordered)} is not registered`,
          ordered.join("+"),
        );
      return found;
    },
  });
}
