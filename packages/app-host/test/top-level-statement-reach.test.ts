/**
 * A top-level statement server code depends on runs on the server, in a mixed module (a component
 * beside a `"use server"` route) and in a module no server code imports. Each case is its own
 * published project, with an ES module server and with the interpreter on both hosts (both with
 * effects analysis on, the default); its route, called as the browser calls it, answers the value
 * native JavaScript gives, or the project refuses at publish, or the call at run time, with a coded
 * diagnostic. Never a stale answer. The ES module server's image loads only modules server code
 * imports, so a statement there that changes server state refuses KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE.
 */
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { encodeTransportTuple } from "@karst/server-operation";
import { afterEach, describe, expect, it } from "vitest";

import { PROJECT_BROWSER_CLIENT_HEADER } from "../../browser-shell/src/project-browser-protocol.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../../project-service/src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../../project-service/src/publication-reader.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  waitForServed,
} from "../../project-service/test/helpers/program-lifecycle.js";

const CONFIGURATIONS = {
  esm: { execution: { defaultExecutor: { client: "interpreter", server: "esm" } } },
  interpreter: {
    execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
    delivery: { ssr: false },
    agent: { protocols: ["source-edit"] },
  },
} as const;
type Configuration = keyof typeof CONFIGURATIONS;

/** A refusal at publish, by its code. */
const refused = (code: string) => ({ refused: code });
/** A refusal of the call at run time, by its code. */
const refusedAtRun = (code: string) => ({ refusedAtRun: code });
type Outcome =
  | { readonly value: unknown }
  | { readonly refused: string }
  | { readonly refusedAtRun: string };

interface Case {
  readonly name: string;
  /** Modules besides `src/app.tsx`; `src/mixed.tsx` holds `Mixed` and the route `answer`. */
  readonly files: Readonly<Record<string, string>>;
  readonly expected: Readonly<Record<Configuration, Outcome>>;
}

/** A mixed module: `statements`, a component, and the route `answer` returning `returned`. */
const mixed = (statements: string, returned: string): string =>
  `${statements}
export function Mixed() { return <i>mixed</i>; }
export async function answer() { "use server"; return ${returned}; }
`;
const both = (outcome: Outcome) => ({ esm: outcome, interpreter: outcome });
const value = (answer: unknown): Outcome => ({ value: answer });

const SHARED_FN = `let sv = 0;
export function setSv(v: number) { sv = v; }
export function svValue() { return sv; }
`;
const SV_ROUTE = `import { svValue } from "./sharedFn";
export function Mixed() { return <i>route</i>; }
export async function answer() { "use server"; return svValue(); }
`;

const CASES: readonly Case[] = [
  {
    name: "a member write through a local alias",
    files: {
      "src/mixed.tsx": mixed(
        "const cfgA: any = {};\nconst aliasA = cfgA;\naliasA.x = 1;",
        'cfgA.x ?? "MISSING"',
      ),
    },
    expected: both(value(1)),
  },
  {
    name: "a call through a local object of functions",
    files: {
      "src/mixed.tsx": mixed(
        "let n1 = 0;\nfunction bump1() { n1 += 1; }\nconst ops1 = { bump: bump1 };\nops1.bump();",
        "n1",
      ),
    },
    expected: both(value(1)),
  },
  {
    name: "a write to exported state another module's route reads",
    files: {
      "src/flags.tsx":
        "export const flags = { on: false };\nflags.on = true;\nexport function Flags() { return <i>flags</i>; }\n",
      "src/mixed.tsx": `import { flags } from "./flags";
export function Mixed() { return <i>route</i>; }
export async function answer() { "use server"; return flags.on; }
`,
    },
    expected: both(value(true)),
  },
  {
    name: "a component module's load-time call that writes state a route reads",
    files: {
      "src/sharedFn.ts": SHARED_FN,
      "src/writer2.tsx":
        'import { setSv } from "./sharedFn";\nsetSv(5);\nexport function Writer() { return <i>writer</i>; }\n',
      "src/mixed.tsx": SV_ROUTE,
    },
    expected: { esm: refused("KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE"), interpreter: value(5) },
  },
  {
    name: "a component module's load-time call into a use esm module",
    files: {
      "src/sharedFn.ts": `"use esm";\n${SHARED_FN}`,
      "src/writer2.tsx":
        'import { setSv } from "./sharedFn";\nsetSv(5);\nexport function Writer() { return <i>writer</i>; }\n',
      "src/mixed.tsx": SV_ROUTE,
    },
    expected: { esm: refused("KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE"), interpreter: value(5) },
  },
  {
    name: "a component module's load-time write to an imported container",
    files: {
      "src/shared.ts":
        "export const shared = { v: 0 };\nexport function sharedV() { return shared.v; }\n",
      "src/writer3.tsx":
        'import { shared } from "./shared";\nshared.v = 5;\nexport function Writer() { return <i>writer</i>; }\n',
      "src/mixed.tsx": `import { sharedV } from "./shared";
export function Mixed() { return <i>route</i>; }
export async function answer() { "use server"; return sharedV(); }
`,
    },
    expected: {
      esm: refused("KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE"),
      interpreter: refused("KST_EXECUTION_PROFILE_UNSUPPORTED"),
    },
  },
  {
    name: "a declaration whose initializer writes server-read state",
    files: {
      "src/mixed.tsx": mixed(
        'const sm = new Map<string, number>();\nconst ok = sm.set("a", 5);',
        'sm.get("a") ?? "MISSING"',
      ),
    },
    expected: both(value(5)),
  },
  {
    name: "a write to globalThis",
    files: {
      "src/mixed.tsx": mixed(
        "(globalThis as any).__x = 5;",
        '(globalThis as any).__x ?? "MISSING"',
      ),
    },
    expected: { esm: value(5), interpreter: refused("KST_EXECUTION_PROFILE_UNSUPPORTED") },
  },
  {
    name: "a write to globalThis in a module no server code imports",
    files: {
      "src/stamp.tsx":
        "(globalThis as any).__x = 5;\nexport function Stamp() { return <i>stamp</i>; }\n",
      "src/mixed.tsx": mixed("", '(globalThis as any).__x ?? "MISSING"'),
    },
    expected: {
      esm: refused("KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE"),
      interpreter: refused("KST_EXECUTION_PROFILE_UNSUPPORTED"),
    },
  },
  {
    name: "a globalThis method call in a module no server code imports",
    files: {
      "src/resize.tsx":
        'globalThis.addEventListener?.("resize", () => {});\nexport function Resize() { return <i>resize</i>; }\n',
      "src/mixed.tsx": mixed("", "1"),
    },
    expected: both(value(1)),
  },
  {
    name: "a destructuring assignment",
    files: {
      "src/mixed.tsx": mixed("let dA = 0;\nlet dB = 0;\n[dA, dB] = [5, 6];", "dA"),
    },
    // The interpreted client runs the mixed module's code; the relaxed interpreter runs the pattern.
    expected: both(value(5)),
  },
  {
    name: "a destructuring assignment in a use esm module",
    files: {
      "src/state.ts":
        '"use esm";\nlet dA = 0;\nlet dB = 0;\n[dA, dB] = [5, 6];\nexport function stateA() { return dA; }\n',
      "src/mixed.tsx": `import { stateA } from "./state";
export function Mixed() { return <i>route</i>; }
export async function answer() { "use server"; return stateA(); }
`,
    },
    // No interpreter runs a `"use esm"` module: the pattern runs natively at module load.
    expected: both(value(5)),
  },
  {
    name: "a store's init call",
    files: {
      "src/mixed.tsx": mixed(
        "function createStore() { let items: number[] = []; return { init: () => { items = [5]; }, all: () => items }; }\nconst store = createStore();\nstore.init();",
        "store.all()",
      ),
    },
    expected: both(refused("KST_UNSUPPORTED_SOURCE_FORM")),
  },
  {
    name: "a class static call",
    files: {
      "src/mixed.tsx": mixed(
        "class Counter { static n = 0; static bump() { Counter.n += 1; } }\nCounter.bump();",
        "Counter.n",
      ),
    },
    expected: both(refused("KST_UNSUPPORTED_SOURCE_FORM")),
  },
  {
    name: "a forEach push",
    files: {
      "src/mixed.tsx": mixed(
        "const fe: number[] = [];\n[1, 2].forEach((x) => { fe.push(x); });",
        "fe.length",
      ),
    },
    expected: both(value(2)),
  },
  {
    name: "a push through a local alias",
    files: {
      "src/mixed.tsx": mixed(
        "const arr: number[] = [];\nconst arrAlias = arr;\narrAlias.push(5);",
        "arr.length",
      ),
    },
    expected: both(value(1)),
  },
  {
    name: "a top-level create",
    files: {
      "src/schema.ts":
        'import { collection } from "karst/db"; export const Note = collection("note", { title: { type: "text", required: true } });',
      "src/mixed.tsx": mixed(
        'import { create } from "karst/db";\ncreate({ collection: "note", data: { title: "x" } });',
        "1",
      ),
    },
    expected: both(refused("KST_SERVER_FUNCTION_INVALID")),
  },
  {
    name: "a top-level switch",
    files: {
      "src/mixed.tsx": mixed(
        'let mode = "a";\nswitch (mode) { case "a": mode = "b"; break; default: mode = "c"; }',
        "mode",
      ),
    },
    expected: both(value("b")),
  },
];

const APP = `import { Mixed, answer } from "./mixed";
export default function App() { return <main><Mixed /><button onClick={() => { void answer(); }}>go</button></main>; }
`;

/** What a published project's route `answer` gives, called as the browser calls it. */
async function outcomeOf(
  files: Readonly<Record<string, string>>,
  configuration: Configuration,
): Promise<Outcome> {
  const fixture = await lifecycleFixture(
    { "src/app.tsx": APP, ...files },
    CONFIGURATIONS[configuration],
  );
  let lane: Awaited<ReturnType<typeof startRuntime>>;
  try {
    lane = await startRuntime(fixture);
  } catch (error) {
    const code = /final project opening was refused \((KST_[A-Z0-9_]+)/u.exec(
      (error as Error).message,
    );
    if (code === null) throw error;
    return refused(code[1]!);
  }
  const selected = await waitForServed(lane, 0);
  const loaded = await lane.history.loadAcceptedRevision(selected);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
    throw new Error(JSON.stringify(loaded));
  }
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  const reference = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences.find((row) => row.exportName === "answer")!;
  const client = await browserClient(lane.runtime.browserUrl);
  const encoded = encodeTransportTuple([]);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  const response = await fetch(
    new URL(
      `/_server/data/${encodeURIComponent(reference.serverReferenceId)}`,
      lane.runtime.browserUrl,
    ),
    {
      method: "POST",
      headers: {
        origin: new URL(lane.runtime.browserUrl).origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "server-function:1",
      },
      body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
    },
  );
  const text = await response.text();
  if (response.status !== 200) {
    const code = (JSON.parse(text) as { readonly code?: string }).code;
    if (code === undefined) throw new Error(`${response.status}: ${text}`);
    return refusedAtRun(code);
  }
  return value(JSON.parse(text));
}

describe.each(Object.keys(CONFIGURATIONS) as Configuration[])(
  "%s configuration",
  (configuration) => {
    afterEach(cleanupLifecycle, 120_000);
    it.each(CASES)(
      "$name",
      async ({ files, expected }) => {
        expect(await outcomeOf(files, configuration)).toEqual(expected[configuration]);
      },
      180_000,
    );
  },
);
