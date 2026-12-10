/**
 * With `admission.effectsAnalysis: false`, every form that loses a static edge runs: a server
 * function that reaches a writing function through a closure, alias, holder or forwarding chain
 * saves its write, on the compiled and the interpreted executor. What cannot run refuses with a code:
 * source-text execution, a computed class member and a dynamic `import()` other than the literal
 * `import("karst/db")` (any `import()` when interpreted) at publication, a use before declaration as the
 * server function's uncaught error (KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN), and a write inside a query as the user's KST_WRITE_IN_QUERY.
 * A real project runtime per executor, real gateway calls.
 */
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { encodeTransportTuple } from "@karst/server-operation";
import { afterAll, describe, expect, it } from "vitest";

import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";

/** Each form's declarations and the body of the server function that reaches `act` through them. */
const FORMS: Readonly<Record<string, readonly [declarations: string, body: string]>> = {
  constArrow: ["const arrow = async (label) => act(label);", "return arrow(label);"],
  wrapped: ["function wrap(f) { return f(); }", "return wrap(() => act(label));"],
  factory: ["const mk = () => async (label) => act(label);", "return mk()(label);"],
  bound: ["", "return act.bind(null)(label);"],
  callbackToArrow: ["const pass = async (cb, label) => cb(label);", "return pass(act, label);"],
  closureToArrow: ["const runIt = async (cb) => cb();", "return runIt(() => act(label));"],
  moduleLet: ["let held = act;", "return held(label);"],
  moduleLetAssigned: [
    "let later: typeof act | undefined;\nfunction assign() { later = act; }\nassign();",
    "return later!(label);",
  ],
  map: ['const map = new Map([["act", act]]);', 'return map.get("act")!(label);'],
  mapFilled: [
    'const slots = new Map<string, typeof act>();\nfunction fill() { slots.set("act", act); }\nfill();',
    'return slots.get("act")!(label);',
  ],
  array: ["const list = [act];", "return list[0](label);"],
  promiseExecutor: [
    "",
    "return new Promise((resolve, reject) => { act(label).then(resolve, reject); });",
  ],
  closure: ["function closing(label) { return () => act(label); }", "return closing(label)();"],
  alias: ["const alias = act;", "return alias(label);"],
  object: ["const holder = { run: act };", "return holder.run(label);"],
  conditional: ["const pick = Math.random() < 2 ? act : null;", "return pick!(label);"],
  chain40: [
    Array.from(
      { length: 40 },
      (_, i) => `const f${i} = (label) => ${i === 0 ? "act" : `f${i - 1}`}(label);`,
    ).join("\n"),
    "return f39(label);",
  ],
  // Holders another module writes: through a registration helper, and a class static.
  registry: ["", 'return registry.get("save")!(label);'],
  classStatic: ["", "return Slots.handler!(label);"],
};

const FORMS_SOURCE = `"use server";
import { create, find } from "karst/db";
import { registry } from "./registry";
import { Slots } from "./slots";
import { filled } from "./fill";
async function act(label) { "use server"; await create({ collection: "note", data: { label } }); return label; }
${Object.entries(FORMS)
  .map(
    ([name, [declarations, body]]) =>
      `${declarations}\nexport async function via${name}(label) { void filled; ${body} }`,
  )
  .join("\n")}
export async function saved(label) {
  return (await find({ collection: "note", where: { label: { equals: label } }, select: { id: true }, limit: null })).length;
}
export async function useBeforeDeclaration() {
  const read = () => declaredLater;
  const value = read();
  const declaredLater = 1;
  return value;
}
`;

const WRITING_SOURCE = `import { GET } from "@solidjs/web/server-functions";
import { create } from "karst/db";
export const writingQuery = GET(async () => {
  "use server";
  await create({ collection: "note", data: { label: "from a query" } });
  return 1;
});
`;

const SOURCES = {
  "src/schema.ts": `import { collection } from "karst/db";
export const Note = collection("note", { label: { type: "text", required: true } });
`,
  "src/registry.ts": `export type Save = (label: string) => Promise<string>;
export const registry = new Map<string, Save>();
export function register(name: string, save: Save) { registry.set(name, save); }
`,
  "src/slots.ts": `import type { Save } from "./registry";
export class Slots { static handler: Save | null = null; }
`,
  "src/fill.ts": `"use server";
import { create } from "karst/db";
import { register } from "./registry";
import { Slots } from "./slots";
async function save(label) { "use server"; await create({ collection: "note", data: { label } }); return label; }
register("save", save);
Slots.handler = save;
export async function filled() { return true; }
`,
  "src/forms.ts": FORMS_SOURCE,
  "src/writing.ts": WRITING_SOURCE,
  "src/app.tsx": `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { writingQuery } from "./writing";
import { saved, useBeforeDeclaration, ${Object.keys(FORMS)
    .map((name) => `via${name}`)
    .join(", ")} } from "./forms";
const writes = query(writingQuery, "writes");
export default function App() {
  const value = createMemo(() => writes());
  return <main><button onClick={() => { void saved("x"); void useBeforeDeclaration(); ${Object.keys(
    FORMS,
  )
    .map((name) => `void via${name}("x");`)
    .join(" ")} }}>x</button><p>{value()}</p></main>;
}
`,
};

const CONFIGURATIONS = {
  compiled: { execution: { defaultExecutor: { client: "interpreter", server: "esm" } } },
  interpreted: { execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" } },
} as const;

describe.each(Object.keys(CONFIGURATIONS) as (keyof typeof CONFIGURATIONS)[])(
  "a %s project with effects analysis off",
  (executor) => {
    let lane: Lane;
    let call: (name: string, args: readonly unknown[]) => Promise<{ status: number; body: any }>;
    let read: (name: string) => Promise<{ status: number; body: any }>;

    afterAll(cleanupLifecycle, 120_000);

    it("publishes the project", async () => {
      lane = await startRuntime(
        await lifecycleFixture(SOURCES, {
          ...CONFIGURATIONS[executor],
          admission: { effectsAnalysis: false },
        }),
      );
      const selector = await waitForServed(lane, 0);
      const loaded = await lane.history.loadAcceptedRevision(selector);
      if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
        throw new Error(JSON.stringify(loaded));
      }
      const publication = await retainedProjectPublicationFromAcceptedRevision({
        loaded,
        intent: loaded.material.deliveryIntent,
      });
      const serverFile = publication.material.files.find(
        (file) => file.role === "server-artifact",
      )!;
      const artifact = acceptedServerArtifactOfPublishedFile(
        serverFile,
        publication.material.files,
      );
      expect(artifact.effectsAnalysis).toBe(false);
      const { serverReferences } = decodeNativeSolidDataOperations(
        artifact.nativeSolidDataOperations!,
      );
      const base = lane.runtime.browserUrl;
      const client = await browserClient(base);
      const headers = {
        origin: new URL(base).origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
      };
      const referenceOf = (name: string, transport: "query" | "operation") =>
        serverReferences.find((row) => row.exportName === name && row.transport === transport)!
          .serverReferenceId;
      const answer = async (response: Response) => {
        const text = await response.text();
        return { status: response.status, body: JSON.parse(text) };
      };
      let instance = 0;
      call = async (name, args) => {
        const encoded = encodeTransportTuple(args);
        if (!encoded.ok) throw new Error(encoded.failure.reason);
        instance += 1;
        return answer(
          await fetch(
            new URL(`/_server/data/${encodeURIComponent(referenceOf(name, "operation"))}`, base),
            {
              method: "POST",
              headers: {
                ...headers,
                "content-type": "application/json",
                "x-server-function-format": "8",
                "x-server-function-instance": `server-function:${instance}`,
              },
              body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
            },
          ),
        );
      };
      read = async (name) =>
        answer(
          await fetch(
            new URL(
              `/_server/data/${encodeURIComponent(referenceOf(name, "query"))}?args=${encodeURIComponent("[]")}`,
              base,
            ),
            { headers },
          ),
        );
    }, 180_000);

    it.each(Object.keys(FORMS))("%s runs and saves its write", async (name) => {
      const answer = await call(`via${name}`, [name]);
      expect(answer, JSON.stringify(answer)).toEqual({ status: 200, body: name });
      expect((await call("saved", [name])).body).toBe(1);
    });

    it("answers a use before declaration as the server function's uncaught error", async () => {
      // With analysis on, publication refuses it (KST_UNSUPPORTED_SOURCE_FORM temporal dead zone read).
      expect(await call("useBeforeDeclaration", [])).toMatchObject({
        status: 500,
        body: {
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          repair: { params: { phase: "handler" } },
        },
      });
    });

    // Interpretation reads `eval` and `Function` as unknown globals. The off-mode twin refuses an
    // `import()` in server code other than `import("karst/db")`, which interpretation refuses.
    const sourceText =
      executor === "compiled" ? "KST_SOURCE_TEXT_EXECUTION" : "KST_EXECUTION_PROFILE_UNSUPPORTED";
    it.each<readonly [label: string, code: string, body: string, declarations: string]>([
      ["eval", sourceText, 'return eval("1");', ""],
      ["new Function", sourceText, 'return new Function("return 1")();', ""],
      ["a non-literal import()", "KST_UNSUPPORTED_SOURCE_FORM", "return import(label);", ""],
      [
        "a literal relative import()",
        "KST_UNSUPPORTED_SOURCE_FORM",
        'return import("./registry");',
        "",
      ],
      ...(executor === "compiled"
        ? []
        : [
            [
              'import("karst/db")',
              "KST_EXECUTION_PROFILE_UNSUPPORTED",
              'return import("karst/db");',
              "",
            ] as const,
          ]),
      [
        "a computed class member",
        "KST_CLASS_FORM_UNSUPPORTED",
        "return new Keyed().run();",
        'const key = "run";\nclass Keyed { [key]() { return 1; } }\n',
      ],
    ])("refuses %s with %s", async (_label, code, body, declarations) => {
      const refused = submitSource(lane, `refuses ${_label}`, {
        "src/forms.ts": `${FORMS_SOURCE}${declarations}export async function refused(label) { ${body} }\n`,
      });
      await expect(refused).rejects.toThrow(`"kind":"refused","diagnostics"`);
      await expect(refused).rejects.toThrow(`"code":"${code}","fault":"user"`);
    });

    it("refuses a write inside a query as the user's, and writes nothing", async () => {
      // With analysis on, publication refuses it (KST_ROUTER_QUERY_SOURCE_INVALID effectful).
      expect(await read("writingQuery")).toMatchObject({
        status: 400,
        body: {
          code: "KST_WRITE_IN_QUERY",
          fault: "user",
          repair: { params: { reason: "query-snapshot-write", query: "writingQuery" } },
        },
      });
      expect((await call("saved", ["from a query"])).body).toBe(0);
    });
  },
);
