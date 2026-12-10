/**
 * browser image replacement for @karst/os/node,
 * selected by the `browser` release variant. Processes, launch channels, Worker threads, byte
 * channels, Karst-internal HTTP, locks and owned directories are the browser runtime's (`./runtime/`),
 * reached through the channel facade boot froze at `globalThis.__browserRuntime.broker`; each seam reaches
 * it only when used. Paths, the identity parsers and the host network facts are runtime-agnostic.
 * The browser image produces its own admitted starter on this composition.
 */
import type {
  AcceptedHistoryDatabase,
  ActivationLock,
  ChildChannels,
  DuplexChannel,
  HostNetworkFacts,
  HttpEndpoints,
  LaunchChannelLayout,
  OwnedDirectory,
  ProcessIdentity,
  ProcessLauncher,
  ProcessLocks,
  WorkerFactory,
} from "@karst/os";
import {
  BrowserRuntimeProfileError,
  readValidatedBrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import { processStatStartTime } from "@karst/os/node/identity";
import { nodeRuntimePaths } from "@karst/os/node/paths";
import { duplexChannel } from "./runtime/channel.js";
import { httpEndpoints } from "./runtime/http.js";
import { hostNetworkFacts } from "./runtime/network.js";
import { webActivationLock, webProcessLocks } from "./runtime/locks.js";
import { ownedDirectory } from "./runtime/owned-directory.js";
import { createChildChannels, createProcessRuntime } from "./runtime/process.js";
import { adoptControlPort, workerFactory } from "./runtime/guest-factory.js";

// This release runs only inside its browser image, under the image's boot configuration.
if (readValidatedBrowserRuntimeProfile() === undefined)
  throw new BrowserRuntimeProfileError("boot-config-invalid");

// One per process: its identity answers for the children its launcher started, so a second
// instance would report this process's live children as absent.
const processRuntime = createProcessRuntime();

export const nodeProcessLauncher: ProcessLauncher = processRuntime.launcher;
export const nodeProcessIdentity: ProcessIdentity = processRuntime.identity;
export const createNodeChildChannels: (layout: LaunchChannelLayout) => ChildChannels = (layout) =>
  createChildChannels(layout);
export const nodeWorkerFactory: WorkerFactory = workerFactory;
export const adoptNodeControlPort = adoptControlPort;
export const nodeDuplexChannel: DuplexChannel = duplexChannel;
export const nodeHttpEndpoints: HttpEndpoints = httpEndpoints;
export const nodeOwnedDirectory: OwnedDirectory = ownedDirectory;
export const nodeProcessLocks: ProcessLocks = webProcessLocks;
export const nodeActivationLock: ActivationLock = webActivationLock;
export const nodeHostNetworkFacts: HostNetworkFacts = hostNetworkFacts(process.env);
/** Browser history is async-initialized and explicitly injected by the service process's session composition. */
export const nodeAcceptedHistoryDatabase: AcceptedHistoryDatabase = Object.freeze({
  open() {
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  },
});
export { nodeRuntimePaths, processStatStartTime };
