// The spell-check Worker (`startSpellingWorker`, `spelling.ts`): builds the English dictionary in
// this thread, posts `ready` (or `failed`), then answers each request with its words' readings.
import { parentPort } from "node:worker_threads";

import { loadEnglishDictionary } from "./spelling-dictionary.js";
import {
  readWord,
  type SpellingWorkerReply,
  type SpellingWorkerRequest,
} from "./spelling-reading.js";

const port = parentPort!;
const post = (reply: SpellingWorkerReply): void => port.postMessage(reply);
try {
  const lexicon = await loadEnglishDictionary();
  port.on("message", ({ id, words }: SpellingWorkerRequest) =>
    post({ kind: "read", id, readings: words.map((word) => readWord(lexicon, word)) }),
  );
  post({ kind: "ready" });
} catch (error) {
  post({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
}
