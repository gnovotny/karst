// TypeScript 6.0.3's `scanJsDocToken` looped forever on a JSDoc word whose `-` is the last
// character before the scan range ends (`/** a-*/`, or a streamed `/** a-fi`): a precedence slip
// let `char === 45` keep the loop going past `end`. `patches/typescript@6.0.3.patch` ports upstream's
// fix (microsoft/TypeScript#63581). Each case parses in a Worker under a deadline, so an unpatched
// TypeScript fails the test instead of hanging the runner.
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

const TYPESCRIPT = createRequire(import.meta.url).resolve("@typescript/typescript6");
/** A parse that has not returned by then is the hang; a healthy one takes milliseconds. */
const PARSE_DEADLINE_MS = 3_000;
/** Loading typescript.js into a fresh Worker, kept apart from the parse deadline. */
const LOAD_DEADLINE_MS = 60_000;

type Case =
  | { readonly kind: "parse"; readonly text: string }
  | { readonly kind: "update"; readonly from: string; readonly to: string };
interface Parsed {
  readonly statements: number;
  readonly jsDocTags: readonly { readonly name?: string; readonly comment?: string }[];
}

const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const ts = require(workerData.typescript);
parentPort.postMessage({ ready: true });
parentPort.once("message", (c) => {
  const parse = (text) => ts.createSourceFile("a.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let sf;
  if (c.kind === "parse") sf = parse(c.text);
  else {
    // An edit that appends to the old text, as a streamed write does.
    sf = ts.updateSourceFile(parse(c.from), c.to, {
      span: { start: c.from.length, length: 0 },
      newLength: c.to.length - c.from.length,
    });
  }
  const jsDocTags = [];
  const visit = (node) => {
    for (const tag of ts.getJSDocTags(node)) {
      jsDocTags.push({ name: tag.name?.getText(sf), comment: ts.getTextOfJSDocComment(tag.comment) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  parentPort.postMessage({ statements: sf.statements.length, jsDocTags });
});
`;

function parseInWorker(c: Case): Promise<Parsed> {
  const worker = new Worker(WORKER, { eval: true, workerData: { typescript: TYPESCRIPT } });
  return new Promise<Parsed>((resolve, reject) => {
    let timer = setTimeout(() => reject(new Error("typescript did not load")), LOAD_DEADLINE_MS);
    worker.on("error", reject);
    worker.on("message", (message: { readonly ready?: true } & Parsed) => {
      clearTimeout(timer);
      if (message.ready) {
        timer = setTimeout(
          () => reject(new Error(`parse did not return within ${PARSE_DEADLINE_MS} ms`)),
          PARSE_DEADLINE_MS,
        );
        worker.postMessage(c);
      } else resolve(message);
    });
  }).finally(() => void worker.terminate());
}

describe("a JSDoc word ending in `-` at the end of the scan range", () => {
  it("parses a comment closing right after the hyphen", async () => {
    await expect(parseInWorker({ kind: "parse", text: "/** a-*/ const x = 1;" })).resolves.toEqual({
      statements: 1,
      jsDocTags: [],
    });
  });

  it("parses a tag comment closing right after the hyphen", async () => {
    const parsed = await parseInWorker({ kind: "parse", text: "/** @param a-*/ function f(a) {}" });
    expect(parsed.statements).toBe(1);
  });

  it("parses a streamed prefix inside an unterminated comment", async () => {
    await expect(parseInWorker({ kind: "parse", text: "/** a-fi" })).resolves.toEqual({
      statements: 0,
      jsDocTags: [],
    });
  });

  it("reparses an incremental update to that prefix", async () => {
    const from = "const a = 1;\n/** a-f";
    const parsed = await parseInWorker({ kind: "update", from, to: `${from}i` });
    expect(parsed.statements).toBe(1);
  });

  it("still scans a hyphenated JSDoc word as one name", async () => {
    // `a - b` would give the name `a` and the comment `- b`.
    const parsed = await parseInWorker({
      kind: "parse",
      text: "/** @see a-b c */\nfunction f() {}",
    });
    expect(parsed.jsDocTags).toEqual([{ name: "a-b", comment: "c" }]);
  });
});
