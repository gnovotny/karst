import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { createProjectActivityBus } from "../../project-service/src/activity.js";
import { encodeTransportTuple } from "@karst/server-operation";
import { PROJECT_BROWSER_CLIENT_HEADER } from "../../browser-shell/src/project-browser-protocol.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../../project-service/src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../../project-service/src/publication-reader.js";
import { SCHEMA } from "../../project-service/test/helpers/interpreted-application-source.js";
import {
  browserClient,
  cleanupLifecycle,
  lifecycleFixture,
  releaseHeaders,
  startRuntime,
  waitForServed,
} from "../../project-service/test/helpers/program-lifecycle.js";

const SHARED = `import { failTyped, failPlain, failCoded, failCaused, failFaulted } from "throwing-package";
export async function authored(): Promise<boolean> { "use server"; throw new Error("mine"); }
export async function parse(): Promise<boolean> { "use server"; JSON.parse("{ secret-value"); return true; }
export async function repeat(): Promise<string> { "use server"; return "x".repeat(-1); }
export async function typed(): Promise<boolean> { "use server"; failTyped(); return true; }
export async function plain(): Promise<boolean> { "use server"; failPlain(); return true; }
export async function coded(): Promise<boolean> { "use server"; failCoded(); return true; }
export async function caused(): Promise<boolean> { "use server"; failCaused(); return true; }
export async function faulted(): Promise<boolean> { "use server"; failFaulted(); return true; }
export async function rethrowAuthored(): Promise<boolean> {
  "use server";
  try { throw new Error("mine"); } catch (error) { throw error; }
}
export async function rethrowParse(): Promise<boolean> {
  "use server";
  try { JSON.parse("{ secret-value"); return true; } catch (error) { throw error; }
}
export async function rethrowTyped(): Promise<boolean> {
  "use server";
  try { failTyped(); return true; } catch (error) { throw error; }
}
export async function rethrowPlain(): Promise<boolean> {
  "use server";
  try { failPlain(); return true; } catch (error) { throw error; }
}
export async function wrapped(): Promise<boolean> {
  "use server";
  try { failTyped(); return true; } catch (error) { throw new Error("could not save", { cause: error }); }
}
export async function text(): Promise<boolean> { "use server"; throw "Too small"; }
export async function record(): Promise<boolean> { "use server"; throw { reason: "private" }; }
export async function rejected(): Promise<boolean> { "use server"; return Promise.reject(new Error("mine")); }
class Refused extends Error {
  constructor(message: string) { super(message); this.name = "DrizzleQueryError"; }
}
export async function subclass(): Promise<boolean> { "use server"; throw new Refused("looks alike"); }`;

const NAMES = [
  "authored",
  "parse",
  "repeat",
  "typed",
  "plain",
  "coded",
  "caused",
  "faulted",
  "rethrowAuthored",
  "rethrowParse",
  "rethrowTyped",
  "rethrowPlain",
  "wrapped",
  "text",
  "record",
  "rejected",
  "subclass",
] as const;

const STRICT_NAMES = ["authored", "typed", "plain", "rethrowTyped", "text", "packageText"] as const;

const STRICT = `"use strict-profile";
import { failTyped, failPlain, failText } from "./failing";
export async function authored(): Promise<boolean> { "use server"; throw new Error("mine"); }
export async function typed(): Promise<boolean> { "use server"; failTyped(); return true; }
export async function plain(): Promise<boolean> { "use server"; failPlain(); return true; }
export async function rethrowTyped(): Promise<boolean> {
  "use server";
  try { failTyped(); return true; } catch (error) { throw error; }
}
export async function text(): Promise<boolean> { "use server"; throw "Too small"; }
export async function packageText(): Promise<boolean> { "use server"; failText(); return true; }`;

/** One module per executor: its directive selects the executor, under one project default. */
const RELAXED_MODULE = "src/relaxed.ts";
const COMPILED_MODULE = "src/compiled.ts";
const STRICT_MODULE = "src/strict.ts";
const ARMS = [
  [RELAXED_MODULE, NAMES],
  [COMPILED_MODULE, NAMES],
  [STRICT_MODULE, STRICT_NAMES],
] as const;

const appOf = () => {
  const local = (index: number, name: string) => `arm${index}_${name}`;
  const arms = ARMS.map(([path, names], index) => ({
    path,
    locals: names.map((name) => [name, local(index, name)] as const),
  }));
  const locals = arms.flatMap(({ locals }) => locals.map(([, name]) => name));
  return `import { action, useAction } from "@solidjs/router";
${arms
  .map(
    ({ path, locals }) =>
      `import { ${locals.map(([name, as]) => `${name} as ${as}`).join(", ")} } from "./${path.slice("src/".length, -".ts".length)}";`,
  )
  .join("\n")}
${locals.map((name) => `const ${name}Action = action(${name}, "${name}");`).join("\n")}
export default function App() {
  ${locals.map((name) => `const ${name}Run = useAction(${name}Action);`).join("\n  ")}
  return <button id="run" onClick={() => { ${locals.map((name) => `void ${name}Run();`).join(" ")} }}>run</button>;
}`;
};

const PACKAGE_SOURCE = `export function failTyped() { throw new TypeError("package internals"); }
export function failPlain() { throw new Error("package plain"); }
export function failCoded() { throw Object.assign(new Error("no such file"), { code: "ENOENT" }); }
export function failCaused() {
  throw new TypeError("fetch failed", { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) });
}
export function failFaulted() { throw Object.assign(new Error("package faulted"), { fault: "user" }); }
export function failText() { throw "package text"; }`;

let packageRoot: string | undefined;
const notes: string[] = [];
let routes: readonly { readonly path: string; readonly handler: { readonly kind: string } }[] = [];
let answersOf: (modulePath: string, names: readonly string[]) => Promise<Record<string, unknown>>;

/** The file's one project, opened by the first case: `waitForServed` polls, which needs a test. */
let started: Promise<void> | undefined;
const stack = () => (started ??= start());

async function start(): Promise<void> {
  packageRoot = await mkdtemp(join(tmpdir(), "karst-throwing-package-"));
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "throwing-package",
      version: "1.0.0",
      type: "module",
      main: "index.js",
    }),
  );
  await writeFile(join(packageRoot, "index.js"), PACKAGE_SOURCE);
  const fixture = await lifecycleFixture(
    {
      "src/app.tsx": appOf(),
      "src/schema.ts": SCHEMA,
      [RELAXED_MODULE]: SHARED,
      [COMPILED_MODULE]: `"use esm";\n${SHARED}`,
      [STRICT_MODULE]: STRICT,
      "src/failing.ts": `"use esm";\n${PACKAGE_SOURCE}`,
    },
    {
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      delivery: { ssr: false },
      agent: { protocols: ["source-edit"] },
    },
    ["@solidjs/router", "throwing-package"],
    {
      programs: true,
      packages: [{ name: "throwing-package", version: "1.0.0", root: packageRoot }],
    },
  );
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "server") notes.push(event.message);
  });
  const lane = await startRuntime(fixture, { activity });
  const selected = await waitForServed(lane, 0);
  const loaded = await lane.history.loadAcceptedRevision(selected);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact");
  if (serverFile === undefined) throw new Error("the selected server artifact is absent");
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  if (artifact.nativeSolidDataOperations === undefined)
    throw new Error("native server references are absent");
  routes = artifact.routes;
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations,
  ).serverReferences;
  const client = await browserClient(lane.runtime.browserUrl);
  const args = encodeTransportTuple([]);
  if (!args.ok) throw new Error(args.failure.reason);
  let instance = 0;
  answersOf = async (modulePath, names) => {
    const answers: Record<string, unknown> = {};
    for (const name of names) {
      const reference = references.find(
        (row) =>
          row.transport === "operation" && row.modulePath === modulePath && row.exportName === name,
      );
      if (reference === undefined)
        throw new Error(`the admitted ${modulePath} ${name} reference is absent`);
      instance += 1;
      const answer = await fetch(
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
            "x-server-function-instance": `server-function:${instance}`,
          },
          body: args.encoded.slice(args.encoded.indexOf("\n") + 1),
        },
      );
      answers[name] = { status: answer.status, body: JSON.parse(await answer.text()) };
    }
    return answers;
  };
}

afterAll(async () => {
  await cleanupLifecycle();
  if (packageRoot !== undefined) await rm(packageRoot, { recursive: true, force: true });
}, 120_000);

const display = (answer: unknown) => {
  const { status, body } = answer as {
    readonly status: number;
    readonly body: {
      readonly code?: string;
      readonly thrown?: string;
      readonly repair?: { readonly params?: { readonly phase?: string } };
    };
  };
  return [status, body.code, body.thrown ?? body.repair?.params?.phase];
};
const AUTHORED = [400, "KST_UNCAUGHT_THROW", "Error: mine"];
const SYSTEM = [500, "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN", "handler"];
/** A built-in's own throw, uncaught: the interpreter reports it at the call, as it does its own. */
const BUILTIN = [400, "KST_INTERPRETED_FORM_UNSUPPORTED", undefined];
/** The compiled module cannot tell a built-in's throw from a package's yet (BUGS #1248). */
const COMPILED_BUILTIN = ["parse", "repeat", "rethrowParse"] as const;

describe("a thrown value on an interpreted entry", () => {
  it("relaxed answers as a compiled module does, and a built-in's own throw as a user fault", async () => {
    await stack();
    // The relaxed arm runs alone first, so the compiled arm's notes cannot satisfy these.
    const relaxed = await answersOf(RELAXED_MODULE, NAMES);
    // The page never holds the text; the project's log does, by a channel with no ordering.
    expect(JSON.stringify(relaxed)).not.toContain("package internals");
    expect(JSON.stringify(relaxed)).not.toContain("secret-value");
    await expect
      .poll(() =>
        notes.some((note) => note.startsWith("typed failed: TypeError: package internals")),
      )
      .toBe(true);
    await expect
      .poll(() => notes.some((note) => note.startsWith("text failed: Too small")))
      .toBe(true);
    // A code with no fault answers nothing, so such an error is as uncoded as any other.
    await expect
      .poll(() => notes.some((note) => note.startsWith("coded failed: Error: no such file")))
      .toBe(true);
    await expect
      .poll(() =>
        notes.some((note) =>
          note.startsWith("caused failed: TypeError: fetch failed (cause: Error: refused)"),
        ),
      )
      .toBe(true);
    // Nor does a fault with no code: a package's error that holds one is uncoded on both arms.
    await expect
      .poll(() => notes.some((note) => note.startsWith("faulted failed: Error: package faulted")))
      .toBe(true);
    // A built-in's own throw the code did not catch is the interpreter's runtime error: it keeps its
    // coded answer, and its text is one row of the project's log, as an uncoded failure's is.
    for (const [name, text] of [
      ["parse", "SyntaxError: "],
      ["repeat", "RangeError: "],
      ["rethrowParse", "SyntaxError: "],
    ] as const) {
      await expect
        .poll(() => notes.filter((note) => note.startsWith(`${name} failed: ${text}`)).length)
        .toBe(1);
    }
    // A deliberate throw is the author's answer: the log holds no row for it.
    expect(
      notes.filter((note) => /^(?:authored|rethrowAuthored|wrapped) failed: /u.test(note)),
    ).toEqual([]);
    // Parity means nothing if both arms ran on one executor.
    const handlerKind = (module: string) =>
      routes.find(({ path }) => path === `${module}/typed`)?.handler.kind;
    expect(handlerKind(COMPILED_MODULE)).toBe("module");
    expect(handlerKind(RELAXED_MODULE)).not.toBe("module");
    const compiled = await answersOf(COMPILED_MODULE, NAMES);
    const table = Object.fromEntries(NAMES.map((name) => [name, display(relaxed[name])])) as Record<
      (typeof NAMES)[number],
      unknown
    >;
    expect(table).toEqual({
      authored: AUTHORED,
      parse: BUILTIN,
      repeat: BUILTIN,
      typed: SYSTEM,
      plain: SYSTEM,
      coded: SYSTEM,
      caused: SYSTEM,
      faulted: SYSTEM,
      rethrowAuthored: AUTHORED,
      rethrowParse: BUILTIN,
      rethrowTyped: SYSTEM,
      // An author who rethrows a package's plain Error chose to show it, on either executor.
      rethrowPlain: [400, "KST_UNCAUGHT_THROW", "Error: package plain"],
      wrapped: [400, "KST_UNCAUGHT_THROW", "Error: could not save"],
      text: SYSTEM,
      record: SYSTEM,
      rejected: SYSTEM,
      subclass: [400, "KST_UNCAUGHT_THROW", "DrizzleQueryError: looks alike"],
    });
    expect({
      ...table,
      ...Object.fromEntries(COMPILED_BUILTIN.map((name) => [name, SYSTEM])),
    }).toEqual(Object.fromEntries(NAMES.map((name) => [name, display(compiled[name])])));
  }, 240_000);

  it("strict reports a compiled module's errors by their own marks, and its own throws as KST_UNCAUGHT_THROW", async () => {
    await stack();
    const strict = await answersOf(STRICT_MODULE, STRICT_NAMES);
    expect(Object.fromEntries(STRICT_NAMES.map((name) => [name, display(strict[name])]))).toEqual({
      authored: AUTHORED,
      packageText: SYSTEM,
      typed: SYSTEM,
      plain: [400, "KST_UNCAUGHT_THROW", "Error: package plain"],
      rethrowTyped: SYSTEM,
      text: [400, "KST_UNCAUGHT_THROW", "Too small"],
    });
  }, 240_000);
});
