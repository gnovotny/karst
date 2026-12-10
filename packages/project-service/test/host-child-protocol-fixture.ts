// A host child reduced to its launch protocol: the child-side steps production runs, over any
// `ChildChannels`. The Node entry passes descriptors; the thread entry passes shared memory.
import type { ChildChannels } from "@karst/os";
import {
  admitProjectServiceHostChild,
  projectServiceHostChildActivationCommands,
  projectServiceHostChildCheckpoint,
  readProjectServiceHostChildCredential,
  writeProjectServiceHostChildActivationReply,
  writeProjectServiceHostChildReadiness,
} from "@karst/app-host/project-service-child-channels";

export async function runHostChildProtocol(
  channels: ChildChannels,
  token: string,
  processId: number,
): Promise<void> {
  const releaseLifeline = await admitProjectServiceHostChild(channels, token, () => undefined);
  try {
    const credential = readProjectServiceHostChildCredential(channels, "credential");
    const evidence = { token, manifestDigest: "b3:manifest", versionId: "v1", processId } as const;
    projectServiceHostChildCheckpoint(channels, {
      ...evidence,
      point: "database-open-before",
      generation: 1,
    });
    writeProjectServiceHostChildReadiness(channels, {
      token,
      processId,
      generation: 1,
      credential,
    });
    for await (const line of projectServiceHostChildActivationCommands(channels)) {
      const { generation, artifactJson } = JSON.parse(line) as {
        readonly generation: number;
        readonly artifactJson: string;
      };
      projectServiceHostChildCheckpoint(channels, {
        ...evidence,
        point: "successor-host-activated",
        generation,
      });
      writeProjectServiceHostChildActivationReply(channels, {
        ok: true,
        token,
        processId,
        generation,
        artifactLength: artifactJson.length,
        artifactSuffix: artifactJson.slice(-12),
      });
    }
  } catch (error) {
    // As the production child: report the failure on the readiness channel, then release the
    // lifeline (on Node its pending read keeps the process until the parent closes its end).
    writeProjectServiceHostChildReadiness(channels, { failure: (error as Error).message });
    throw error;
  } finally {
    releaseLifeline();
  }
}
