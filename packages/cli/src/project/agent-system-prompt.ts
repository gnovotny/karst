import {
  controlProtocolFailed,
  type ProjectAgentAttachmentGrant,
  type ProjectAgentToolSpec,
} from "@karst/project-service";

function ownCanonicalTools(
  tools: readonly ProjectAgentToolSpec[],
): readonly ProjectAgentToolSpec[] {
  if (!Array.isArray(tools) || tools.length === 0) {
    throw controlProtocolFailed("invalid-shape", "attached manifest tools are invalid");
  }
  let previous: string | undefined;
  const owned = tools.map((tool, index) => {
    if (
      tool === null ||
      typeof tool !== "object" ||
      typeof tool.name !== "string" ||
      tool.name.length === 0 ||
      tool.name.includes("\0") ||
      tool.name.includes(",") ||
      typeof tool.description !== "string" ||
      tool.description.length === 0 ||
      tool.inputSchema === null ||
      typeof tool.inputSchema !== "object" ||
      Array.isArray(tool.inputSchema) ||
      (tool.outputSchema !== undefined &&
        (tool.outputSchema === null ||
          typeof tool.outputSchema !== "object" ||
          Array.isArray(tool.outputSchema))) ||
      (tool.privateBridgeMetadata !== undefined &&
        (tool.privateBridgeMetadata === null ||
          typeof tool.privateBridgeMetadata !== "object" ||
          Array.isArray(tool.privateBridgeMetadata))) ||
      (previous !== undefined && previous >= tool.name)
    ) {
      throw controlProtocolFailed(
        "invalid-shape",
        `attached manifest tool ${index} is duplicate, noncanonical, or invalid`,
      );
    }
    previous = tool.name;
    return Object.freeze({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
      ...(tool.privateBridgeMetadata === undefined
        ? {}
        : { privateBridgeMetadata: tool.privateBridgeMetadata }),
    });
  });
  return Object.freeze(owned);
}

function ownCanonicalProtocolIds(ids: readonly string[]): readonly string[] {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw controlProtocolFailed("invalid-shape", "attached protocolIds are invalid");
  }
  let previous: string | undefined;
  const owned = ids.map((id) => {
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.includes("\0") ||
      (previous !== undefined && previous >= id)
    ) {
      throw controlProtocolFailed("invalid-shape", "attached protocolIds are not canonical");
    }
    previous = id;
    return id;
  });
  return Object.freeze(owned);
}

function ownPromptSections(
  sections: ProjectAgentAttachmentGrant["promptSections"],
  prompt: string,
): ProjectAgentAttachmentGrant["promptSections"] {
  if (!Array.isArray(sections) || sections.length === 0) {
    throw controlProtocolFailed("invalid-shape", "attached prompt sections are invalid");
  }
  const ids = new Set<string>();
  let total = 0;
  const owned = sections.map((section, index) => {
    if (
      section === null ||
      typeof section !== "object" ||
      typeof section.id !== "string" ||
      section.id.length === 0 ||
      section.id.includes("\0") ||
      ids.has(section.id) ||
      !Number.isSafeInteger(section.byteLength) ||
      section.byteLength < 0 ||
      total > Number.MAX_SAFE_INTEGER - section.byteLength
    ) {
      throw controlProtocolFailed(
        "invalid-shape",
        `attached prompt section ${index} is duplicate or invalid`,
      );
    }
    ids.add(section.id);
    total += section.byteLength;
    return Object.freeze({ id: section.id, byteLength: section.byteLength });
  });
  const promptByteLength = Buffer.byteLength(prompt, "utf8");
  if (total !== promptByteLength) {
    throw controlProtocolFailed(
      "invalid-shape",
      `attached prompt section sizes (${total}) do not correspond to prompt bytes (${promptByteLength})`,
    );
  }
  return Object.freeze(owned);
}

/**
 * Re-own the service grant before provider launch. Reconstructs neither the
 * prompt nor the advertised roster. The control-reply decoder already checked
 * both digests against these bytes, so they are not hashed again here.
 */
export function verifyAttachedAgentGrant(
  grant: ProjectAgentAttachmentGrant,
): ProjectAgentAttachmentGrant {
  const protocolIds = ownCanonicalProtocolIds(grant.protocolIds);
  if (
    !Array.isArray(grant.instructionSet) ||
    !grant.instructionSet.every((id) => typeof id === "string" && id.length > 0)
  ) {
    throw controlProtocolFailed("invalid-shape", "attached instruction options are invalid");
  }
  if (grant.agentNetwork !== "full" && grant.agentNetwork !== "allowlist") {
    throw controlProtocolFailed("invalid-shape", "attached agent network is invalid");
  }
  const tools = ownCanonicalTools(grant.manifest.tools);
  const manifest = Object.freeze({ tools });
  if (
    typeof grant.prompt !== "string" ||
    grant.prompt.length === 0 ||
    grant.prompt.includes("\0")
  ) {
    throw controlProtocolFailed("invalid-shape", "attached prompt bytes are invalid");
  }
  const promptSections = ownPromptSections(grant.promptSections, grant.prompt);
  const snapshot = grant.snapshot;
  const head = grant.acceptedHead;
  if (
    snapshot.head.sessionId !== head.sessionId ||
    snapshot.head.walEpoch !== head.walEpoch ||
    snapshot.head.seq !== head.seq ||
    snapshot.head.projectId !== head.projectId
  ) {
    throw controlProtocolFailed(
      "invalid-shape",
      "attached snapshot does not correspond to accepted head",
    );
  }
  return Object.freeze({
    attachmentId: grant.attachmentId,
    credential: grant.credential,
    acceptedHead: head,
    protocolIds,
    instructionSet: grant.instructionSet,
    agentNetwork: grant.agentNetwork,
    manifest,
    manifestDigest: grant.manifestDigest,
    snapshot,
    prompt: grant.prompt,
    promptDigest: grant.promptDigest,
    promptSections,
  });
}
