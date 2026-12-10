// One document's project controls, shared by Studio's Settings tab and the dock's Quick settings:
// the Project actions, Deploy, and what waits for a restart. One copy per document gives one report
// subscription, one deploy poll and one toast per outcome, and the same restart banner in both
// places. The first surface to need them creates them over its channels; the last to let go
// disposes them. Both surfaces can be on screen at once, so a confirmation shows only in the
// surface the person last used (`claim`).

import { createRoot, createSignal, onCleanup, runWithOwner, type Accessor } from "solid-js";

import { deployPageChannel, type DeployChannel } from "./deploy-channel";
import { createDeployActions, type DeployActions } from "./deploy-panel";
import { readKarstboxFlag } from "./karstbox-flag";
import {
  createKarstboxProjectChannel,
  projectPageChannel,
  type ProjectChannel,
} from "./project-channel";
import { createProjectActions, type ProjectActions } from "./project-panel";
import { helmKarstboxBridge } from "./replays-screen";
import { NO_RESTART_NEEDS, type RestartNeeds } from "./restart-banner";

export interface ProjectControls {
  readonly project: ProjectActions;
  readonly deploy: DeployActions;
  /** What waits for a restart, as Configuration and Secrets report it (R4). */
  readonly restartNeeds: Accessor<RestartNeeds>;
  setRestartNeeds(update: (needs: RestartNeeds) => RestartNeeds): void;
}

/** One surface's hold on the controls. */
export interface ProjectSurface extends ProjectControls {
  /** This surface created the controls, which read their status as they were created. */
  readonly created: boolean;
  /**
   * Whether this surface shows the confirmations: the one last pressed or focused while it is
   * open, else the one opened last. Exactly one open surface shows them.
   */
  readonly ownsDialogs: Accessor<boolean>;
  /** The person pressed or focused this surface. */
  claim(): void;
}

export interface ProjectControlChannels {
  /** `null` on a karstbox editor without a page to act on: every action stays disabled. */
  readonly project: ProjectChannel | null;
  readonly deploy: DeployChannel;
}

interface Held {
  readonly controls: ProjectControls;
  /** The open surfaces, in the order they opened. */
  readonly surfaces: Accessor<readonly symbol[]>;
  setSurfaces(update: (surfaces: readonly symbol[]) => readonly symbol[]): void;
  readonly claimed: Accessor<symbol | null>;
  setClaimed(surface: symbol | null): void;
  /** How many surfaces hold the controls; a plain count, read at once in a cleanup. */
  users: number;
  readonly dispose: () => void;
}

const HELD = new WeakMap<Document, Held>();

/**
 * The document's project controls, held by the calling owner as one surface until it is cleaned
 * up. `channels` is read only when this call creates them.
 */
export function useProjectControls(
  document: Document,
  channels: () => ProjectControlChannels,
): ProjectSurface {
  let held = HELD.get(document);
  const created = held === undefined;
  if (held === undefined) {
    const { project, deploy } = channels();
    // Detached: the controls outlive the surface that created them while another holds them.
    held = runWithOwner(null, () =>
      createRoot((dispose): Held => {
        const [restartNeeds, setRestartNeeds] = createSignal<RestartNeeds>(NO_RESTART_NEEDS);
        // Surfaces register as they mount and leave in their cleanup: both write from an owned scope.
        const [surfaces, setSurfaces] = createSignal<readonly symbol[]>([], { ownedWrite: true });
        const [claimed, setClaimed] = createSignal<symbol | null>(null, { ownedWrite: true });
        return {
          controls: {
            project: createProjectActions(project),
            deploy: createDeployActions(deploy),
            restartNeeds,
            setRestartNeeds: (update) => setRestartNeeds(update),
          },
          surfaces,
          setSurfaces: (update) => setSurfaces(update),
          claimed,
          setClaimed: (surface) => setClaimed(() => surface),
          users: 0,
          dispose,
        };
      }),
    );
    HELD.set(document, held);
  }
  const current = held;
  const surface = Symbol("project surface");
  current.users += 1;
  current.setSurfaces((surfaces) => [...surfaces, surface]);
  onCleanup(() => {
    current.users -= 1;
    if (current.users > 0) {
      // A claim by a closed surface falls back to the one opened last (`ownsDialogs`).
      current.setSurfaces((surfaces) => surfaces.filter((entry) => entry !== surface));
      return;
    }
    if (HELD.get(document) === current) HELD.delete(document);
    current.dispose();
  });
  return {
    ...current.controls,
    created,
    ownsDialogs: () => {
      const open = current.surfaces();
      const claimed = current.claimed();
      const owner = claimed !== null && open.includes(claimed) ? claimed : open.at(-1);
      return owner === surface;
    },
    claim: () => current.setClaimed(surface),
  };
}

/** The page's Project transports, resolved as Studio's Settings tab resolves them. */
export function pageProjectChannels(): ProjectControlChannels {
  let project = null;
  if (!readKarstboxFlag(document)) project = projectPageChannel();
  else {
    // An unframed editor has no page to act on: the shell made no bridge.
    const bridge = helmKarstboxBridge();
    if (bridge !== null) project = createKarstboxProjectChannel({ bridge });
  }
  return { project, deploy: deployPageChannel() };
}
