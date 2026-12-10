// Node implementations of the @karst/os ports: Linux, with macOS branches for locks, process
// identity and the owned directory.
export { nodeDuplexChannel } from "./channel.js";
export { adoptNodeControlPort, nodeWorkerFactory, wrapNodeWorker } from "./worker.js";
export { nodeHostNetworkFacts, nodeProcessIdentity, processStatStartTime } from "./identity.js";
export { nodeActivationLock } from "./lock.js";
export { nodeProcessLocks } from "./locks.js";
export { nodeOwnedDirectory } from "./owned-directory.js";
export { createNodeChildChannels, nodeProcessLauncher } from "./launcher.js";
export { nodeAcceptedHistoryDatabase } from "./sqlite.js";
export { nodeRuntimePaths } from "./paths.js";
export { nodeHttpEndpoints } from "./http.js";
