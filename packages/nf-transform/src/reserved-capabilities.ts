/** Closed roster of publisher-minted capability modules and their sole export. */
export const RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER: ReadonlyMap<string, string> = new Map([
  ["karst/auth", "currentUser"],
  ["karst/db", "drizzle"],
  ["karst/storage", "Storage"],
]);

/** Runtime capability-root path for each publisher-minted module. */
export const RESERVED_CAPABILITY_PATH_BY_SPECIFIER: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["karst/auth", Object.freeze(["me"])],
    ["karst/db", Object.freeze(["db"])],
    ["karst/storage", Object.freeze(["storage"])],
  ]);

/**
 * The effect root of `asSystem` from `karst/auth`. It reaches no host capability: it changes what
 * the Worker's collection compile reads, and its callback's effects are the call's.
 */
export const AS_SYSTEM_CAPABILITY_PATH: readonly string[] = Object.freeze(["auth", "asSystem"]);

export const RESERVED_CAPABILITY_SPECIFIERS: ReadonlySet<string> = new Set(
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.keys(),
);

export const RESERVED_CAPABILITY_NAMESPACE_NAMES: ReadonlySet<string> = new Set(
  RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.values(),
);

/**
 * Complete named exports on a module that also carries a capability. Entries
 * other than the canonical capability export are ordinary authoring values and
 * must never acquire capability authority from their shared specifier.
 */
export const RESERVED_MODULE_NAMED_EXPORTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["karst/auth", Object.freeze(new Set(["currentUser", "asSystem"]))],
  [
    "karst/db",
    Object.freeze(
      new Set([
        "collection",
        "find",
        "findById",
        "findOne",
        "count",
        "aggregate",
        "distinct",
        "create",
        "createMany",
        "update",
        "remove",
        "updateMany",
        "removeMany",
        "relationshipOptions",
        "transaction",
        "drizzle",
      ]),
    ),
  ],
]);

export function isReservedCapabilitySpecifier(specifier: string): boolean {
  return RESERVED_CAPABILITY_SPECIFIERS.has(specifier);
}

export function isReservedCapabilityNamespaceName(name: string): boolean {
  return RESERVED_CAPABILITY_NAMESPACE_NAMES.has(name);
}

/** True only for the binding that receives runtime capability authority. */
export function isReservedCapabilityBinding(specifier: string, imported: string): boolean {
  const canonical = RESERVED_CAPABILITY_NAMESPACE_BY_SPECIFIER.get(specifier);
  return canonical !== undefined && (imported === "*" || imported === canonical);
}

/**
 * Ordinary first-party author-importable packages on the client vehicle.
 * Named imports are admitted only when classified membership is available
 * for the specifier — injected for `karst/catalog`, closed and exact for
 * the others. Namespace, default, unknown names and internal
 * `karst/` paths still refuse.
 */
export const AUTHOR_IMPORTABLE_SPECIFIERS: ReadonlySet<string> = new Set([
  "karst/catalog",
  "karst/catalog/logic",
  "karst/reactive-data",
  "karst/programs",
  "karst/chat",
  "karst/templates",
]);

/** Closed named-export membership for author-importable specifiers that do not use injected catalog classification. */
export const AUTHOR_IMPORTABLE_NAMED_EXPORTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // The export list of `@karst/catalog`'s `src/logic/index.ts` (its purity test pins the two equal).
  [
    "karst/catalog/logic",
    Object.freeze(
      new Set(["calendarRangeWhere", "dateBucketKeys", "filterBarWhere", "recordSlug"]),
    ),
  ],
  [
    "karst/reactive-data",
    Object.freeze(new Set(["withLiveRefresh", "withOptimism", "createOptimisticView"])),
  ],
  ["karst/programs", Object.freeze(new Set(["Program"]))],
  // `chatInternals` is `karst/helm`'s view of chat, never an author import.
  [
    "karst/chat",
    Object.freeze(
      new Set([
        "conversations",
        "Chat",
        "CompactChat",
        "ChatRoot",
        "ChatTranscript",
        "ChatComposer",
        "ChatQueue",
        "ChatStop",
        "ChatRoutePicker",
        "ChatModelPicker",
        "ChatPicks",
        "ChatPageContext",
      ]),
    ),
  ],
  ["karst/templates", Object.freeze(new Set(["hole", "instanceKey", "optionalMember"]))],
]);

/**
 * Type-only public exports; this roster never admits a runtime import binding. A type binding
 * consults it beside the injected `karst/catalog` membership, which holds only runtime names.
 */
export const AUTHOR_IMPORTABLE_TYPE_EXPORTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  // `PUBLIC_TYPE_EXPORTS` of `@karst/catalog`'s `public-surface.ts`.
  ["karst/catalog", Object.freeze(new Set(["AppConfig", "RecordColors"]))],
  [
    "karst/programs",
    Object.freeze(
      new Set([
        "ProgramProps",
        "ProgramHandle",
        "ProgramsProviderV7",
        "GenerateOptions",
        "RunQuestion",
        "GenerateResult",
        "StatusResult",
        "CancelResult",
        "RepairResult",
        "SaveResult",
        "ReleaseResult",
        "ProgramsRefusal",
      ]),
    ),
  ],
  [
    "karst/chat",
    Object.freeze(
      new Set([
        "Conversation",
        "ConversationSummary",
        "ConversationState",
        "OpenConversationOptions",
        "ChatProps",
        "ChatRootProps",
        "ChatTranscriptProps",
        "ChatComposerProps",
        "ChatQueueProps",
      ]),
    ),
  ],
  ["karst/templates", Object.freeze(new Set(["LucideIcon"]))],
]);

export function isAuthorImportableSpecifier(specifier: string): boolean {
  return AUTHOR_IMPORTABLE_SPECIFIERS.has(specifier);
}
