import { releaseAgentGrant, type AgentAttachmentRegistry } from "../../src/attachment.js";
import type { HelmAttachmentPort } from "../../src/helm-session.js";

/**
 * Helm's attachment release and reads over a bare registry: the runtime's release decision
 * (`releaseAgentGrant`) without its activity, claims or writer holds, and the registry read in
 * place of Helm's copy, which on one thread equals it.
 */
export function registryAttachmentPort(
  registry: AgentAttachmentRegistry,
): Omit<HelmAttachmentPort, "attachConversation"> {
  return {
    releaseAgent: (grant) =>
      releaseAgentGrant(
        registry,
        {
          rollbackAgent(request) {
            if (!registry.rollback(request)) throw new Error("rollback mismatch");
          },
          async detachAgent(request) {
            await registry.detach(request);
          },
        },
        grant,
      ),
    liveAttachment: (id) =>
      (id === undefined ? registry.live : registry.get(id))?.attachmentId ?? null,
    heldAttachmentIds: () => registry.attachmentIds,
  };
}
