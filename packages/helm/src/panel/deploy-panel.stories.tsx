import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type {
  ProjectDeployRecordV1,
  ProjectDeployStateV1,
  ProjectDeployStatusV1,
} from "../project-deploy-protocol";
import type { DeployChannel, DeployStatusReply } from "./deploy-channel";
import { createDeployActions, DeployRow } from "./deploy-panel";
import { RowCard, TAB_BODY_CLASS } from "./settings-layout";

const meta = { title: "Helm/Settings/Deploy" } satisfies Meta;

export default meta;

const ID = "0b7f2d1c-0000-4000-8000-000000000000";

const reply = (
  deploy: ProjectDeployStateV1,
  availability: ProjectDeployStatusV1["availability"] = { available: true },
  deploys: readonly ProjectDeployRecordV1[] = [],
): DeployStatusReply => ({
  kind: "status",
  status: { revision: 3, outcome: "deploy-status", availability, deploy, deploys },
});

/** A listed deploy `minutes` old: available within the hour unless refused, else expired. */
const listed = (
  deployId: string,
  minutes: number,
  name = "my-app",
  refused = false,
): ProjectDeployRecordV1 => {
  const deployedAt = Date.now() - minutes * 60_000;
  const base = {
    deployId,
    deployedAt,
    updatedAt: null,
    acceptedRevisionId: `apr2_b3:${String(minutes % 10).repeat(32)}`,
    url: `https://${name}.brisk-otter.workers.dev`,
    expiresAt: deployedAt + 60 * 60_000,
  };
  if (refused) return { ...base, standing: "token-refused" };
  return minutes < 60
    ? { ...base, standing: "available", claimUrl: "https://dash.cloudflare.com/claim/abc" }
    : { ...base, standing: "expired" };
};

/** A channel whose status answers `status`; Deploy runs through the stages, Delete deletes. */
function fixtureChannel(status: DeployStatusReply): DeployChannel {
  const stages = ["exporting", "building", "creating-account", "uploading"] as const;
  let polls = 0;
  return {
    status: (deployId) => {
      if (deployId === undefined) return Promise.resolve(status);
      const stage = stages[++polls];
      return Promise.resolve(
        stage === undefined
          ? reply({ kind: "deployed", deployId: ID }, { available: true }, [listed(ID, 0)])
          : reply({ kind: "running", deployId: ID, stage }),
      );
    },
    deploy: () => Promise.resolve(reply({ kind: "running", deployId: ID, stage: "exporting" })),
    update: (deployId) =>
      Promise.resolve(
        reply({ kind: "running", deployId: ID, stage: "exporting", updates: deployId }),
      ),
    remove: (deployId) => Promise.resolve(reply({ kind: "deleted", deployId })),
    forget: () => Promise.resolve(reply({ kind: "idle" })),
  };
}

const frame = (status: DeployStatusReply) => (
  <div
    class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
    style={{ width: "520px" }}
  >
    <div class={TAB_BODY_CLASS}>
      <RowCard>
        <DeployRow actions={createDeployActions(fixtureChannel(status))} waits={false} />
      </RowCard>
    </div>
  </div>
);

/** Ready: Deploy opens the terms dialog, then runs through each stage to a result. */
export const Ready: StoryObj<typeof meta> = { render: () => frame(reply({ kind: "idle" })) };

/** A page without a relay: Deploy is disabled with its code. */
export const NoRelay: StoryObj<typeof meta> = {
  render: () =>
    frame(
      reply(
        { kind: "idle" },
        {
          available: false,
          diagnostic: {
            code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE",
            message: "Deploy needs the page's network relay to reach Cloudflare's API.",
          },
        },
      ),
    ),
};

export const Running: StoryObj<typeof meta> = {
  render: () => frame(reply({ kind: "running", deployId: ID, stage: "creating-account" })),
};

/** Past deploys, newest first: one claimable with Delete (after its dialog), then ended ones. */
export const Deployed: StoryObj<typeof meta> = {
  render: () =>
    frame(
      reply({ kind: "deployed", deployId: ID }, { available: true }, [
        listed(ID, 18),
        listed("1c2d3e4f-0000-4000-8000-000000000000", 95, "notes"),
        listed("2d3e4f5a-0000-4000-8000-000000000000", 30, "todo", true),
      ]),
    ),
};

export const Failed: StoryObj<typeof meta> = {
  render: () =>
    frame(
      reply({
        kind: "failed",
        deployId: ID,
        diagnostics: [
          {
            code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
            message: "This runtime cannot build the app for Cloudflare yet.",
          },
        ],
      }),
    ),
};
