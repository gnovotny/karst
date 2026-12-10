// @new-seam: recoverable query refresh change stream
import { MemoryChangeStream } from "../../src/query/testing/memory-change-stream";
import { runChangeStreamReaderContract } from "../../src/query/testing/change-stream-contract-suite";

runChangeStreamReaderContract("MemoryChangeStream", {
  make: () => Promise.resolve(new MemoryChangeStream()),
});
