// In-process implementations of the @karst/os ports for tests: no socket, no descriptor,
// no `node:worker_threads` port class on the consumer's side of the seam.
export { createMemoryDuplexChannel, memoryDuplexPair } from "./channel.js";
export {
  adoptEventTargetControlPort,
  createInProcessWorkerFactory,
  EventTargetPort,
  type InProcessWorkerFactory,
  type InProcessWorkerScope,
} from "./worker.js";
export {
  closeChildEnds,
  closeParentEnds,
  createSharedChannelSet,
  SharedByteChannel,
  sharedChannelReadable,
  sharedChannelWritable,
  sharedChildChannels,
  type SharedByteChannelHold,
  type SharedByteChannelOptions,
  type SharedByteChannelState,
  type SharedChannelSet,
  type SharedChannelSetInit,
} from "../shared-channel.js";
export {
  createThreadLauncher,
  threadChildChannels,
  type ThreadLauncher,
} from "./thread-launcher.js";
export {
  acceptedHistoryBlobOwnershipViolations,
  acceptedHistoryDatabaseContractViolations,
} from "./accepted-history-database-contract.js";
export {
  nodeBackedBrowserHistoryDatabase,
  type InjectedStorageFailure,
  type NodeBackedBrowserHistoryDatabase,
} from "./browser-sqlite-quota.js";
