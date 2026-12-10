/**
 * The boundary's two ends over one `MessageChannel` (`authoring-proxy.ts`, `serving-proxy.ts`):
 * every member of the three port tables crosses, with its arguments and answer cloned; events,
 * one-shot members, signals and observations' NormFiles cross as data (serving issues a file again
 * only when its inputs changed, warm = cold, a task per issued file), an observation's roster
 * crosses as atlas's carrier, decoded once at receive against the roster the connection last
 * decoded for its target (only changed modules are decoded again, warm = cold, a task per decoded
 * part), and its facts bind to that roster; a failed channel rejects
 * every pending request and closes the classifier's catalog sessions. A failure outside serving's
 * close is authoring stopped: serving holds delivery with KST_AUTHORING_STOPPED and answers coded.
 */
import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";
import {
  authenticatedAuthoredSourceTextOf,
  issuedNormalizationOfV1,
  issuedSpansOfV1,
  restoreNormalizedFileV1,
  type NormFile,
} from "@karst/nf-transform";
import { decodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { authoredSiteRoster } from "@karst/atlas";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";

import { appRequestRefusedV1 } from "../src/app-request-result.js";
import { createAuthoringEvents, type AuthoringEventV1 } from "../src/authoring-events.js";
import { openServingEndV1, tablePathsV1 } from "../src/authoring-proxy.js";
import {
  AUTHORING_PORTS_V1,
  HELM_PORTS_V1,
  SERVING_PORTS_V1,
  type PortTableV1,
} from "../src/boundary-ports.js";
import { createClassifierAuthoringRequests } from "../src/classifier-authoring-requests.js";
import {
  classifierOverAuthoringRequests,
  type ClassifierAuthoringRequestV1,
} from "@karst/classifier/controller";
import type {
  AuthoringPortsV1,
  HelmAuthoringPortsV1,
  ServingPortsV1,
} from "../src/runtime-boundary.js";
import {
  crossObservationV1,
  knownRostersV1,
  receiveObservationV1,
} from "../src/observation-crossing.js";
import { openAuthoringEndV1 } from "../src/serving-proxy.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

type Call = readonly [path: string, args: readonly unknown[]];

/** A port with every member of `table`: each records its call; a request answers its path. */
function recording(table: PortTableV1, prefix: string, calls: Call[]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(table).map(([key, entry]) => {
      const path = `${prefix}.${key}`;
      if (typeof entry.kind !== "string")
        return [key, recording(entry as PortTableV1, path, calls)];
      if (entry.kind === "data") return [key, { data: path }];
      return [
        key,
        entry.kind === "request"
          ? async (...args: unknown[]) => {
              calls.push([path, args]);
              return { answered: path };
            }
          : (...args: unknown[]) => {
              calls.push([path, args]);
            },
      ];
    }),
  );
}

const leafOf = (root: unknown, path: string): ((...args: unknown[]) => unknown) =>
  path
    .split(".")
    .slice(1)
    .reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], root) as never;

function connect(
  overrides: {
    readonly serving?: Partial<ServingPortsV1>;
    readonly helm?: Partial<HelmAuthoringPortsV1>;
    readonly requests?: Partial<AuthoringPortsV1["requests"]>;
  } = {},
) {
  const calls: Call[] = [];
  const listenerErrors: unknown[] = [];
  const events = createAuthoringEvents((error) => listenerErrors.push(error));
  let wire!: { resolve(): void };
  const portsWired = new Promise<void>((resolve) => (wire = { resolve }));
  const recorded = recording(AUTHORING_PORTS_V1, "authoring", calls);
  const authoring = {
    ...recorded,
    requests: { ...(recorded["requests"] as object), ...overrides.requests },
    events,
    portsWired,
    controlMembers: Promise.resolve(["status"]),
  } as unknown as AuthoringPortsV1;
  let helmProxy: HelmAuthoringPortsV1 | undefined;
  const servingPorts = {
    ...recording(SERVING_PORTS_V1, "serving", calls),
    async startHelm(helm: HelmAuthoringPortsV1) {
      helmProxy = helm;
    },
    ...overrides.serving,
  } as unknown as ServingPortsV1;
  const { port1, port2 } = new MessageChannel();
  closers.push(() => port1.close());
  const servingEnd = openServingEndV1(port2);
  const serving = openAuthoringEndV1(port1, authoring, servingEnd.serve(servingPorts));
  const helm = {
    ...recording(HELM_PORTS_V1, "helm", calls),
    ...overrides.helm,
  } as unknown as HelmAuthoringPortsV1;
  return {
    servingEnd,
    calls,
    events,
    wire: () => wire.resolve(),
    serving,
    authoring: servingEnd.authoring,
    helm,
    helmProxy: () => helmProxy!,
    port: port1,
    listenerErrors,
  };
}

const APP_SOURCE =
  'export default function App() {\n  const title = "Hi";\n  return <main>\n' +
  "    <h1>{title}</h1>\n    <p>one</p>\n    <p>two</p>\n  </main>;\n}\n";

const NOTE_SOURCE = 'export function Note() {\n  return <aside class="note">later</aside>;\n}\n';

/** A clean project observation of `modules`, each normalized afresh, with its semantic facts. */
function observationOf(modules: readonly { readonly path: string; readonly source: string }[]) {
  const norm = normalizeProjectModulesSync(modules, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  const roster = authoredSiteRoster({
    revision: 1,
    head: { sessionId: "s", walEpoch: "e", seq: 0, projectId: `npr2_b3:${"c".repeat(32)}` },
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const semantic = createSourceFactsV1({ roster, norm });
  const observation = {
    target: { kind: "project" },
    basis: { kind: "project", snapshot: { head: roster.head } },
    draft: { dirty: false },
    files: modules.map(({ path, source }) => ({ path, source })),
    semantic,
  };
  return { observation, semantic };
}

/** A clean project observation of one module, with its semantic facts. */
const appObservation = () => observationOf([{ path: "src/app.tsx", source: APP_SOURCE }]);

/** The files serving issued while `run` ran (`project-service.observation-crossing.files-issued`). */
async function filesIssued<T>(run: () => Promise<T>): Promise<{ value: T; issued: number }> {
  let issued = 0;
  const work = globalThis as { __karstWorkSinkV1?: unknown };
  work.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      if (name === "project-service.observation-crossing.files-issued") issued += amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: await run(), issued };
  } finally {
    delete work.__karstWorkSinkV1;
  }
}

/** The work counts `names` took while `run` ran. */
async function counted<T>(
  names: readonly string[],
  run: () => Promise<T>,
): Promise<{ value: T; counts: number[] }> {
  const counts = names.map(() => 0);
  const work = globalThis as { __karstWorkSinkV1?: unknown };
  work.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      const at = names.indexOf(name);
      if (at >= 0) counts[at]! += amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    return { value: await run(), counts };
  } finally {
    delete work.__karstWorkSinkV1;
  }
}

/** The tasks other work ran in while `run` settled: one per task `run` yielded. */
async function tasksWhile(run: () => Promise<unknown>): Promise<number> {
  let tasks = 0;
  let settled = false;
  const tick = () => {
    if (settled) return;
    tasks += 1;
    setImmediate(tick);
  };
  setImmediate(tick);
  await run();
  settled = true;
  return tasks;
}

const PARTS = "atlas.authored-site-roster.parts-validated";

/** Calls every member of `table` on `proxy`: each request answers its path; posts arrive. */
async function crossEvery(
  table: PortTableV1,
  prefix: string,
  proxy: unknown,
  calls: Call[],
  fence: () => Promise<void>,
): Promise<void> {
  const paths = tablePathsV1(table, prefix);
  expect(paths.length).toBeGreaterThan(0);
  const answers: unknown[] = [];
  for (const path of paths) answers.push(await leafOf(proxy, path)(path, { at: path }));
  await fence();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (const path of paths) expect(calls).toContainEqual([path, [path, { at: path }]]);
  const requests = paths.filter((path) => answers[paths.indexOf(path)] !== undefined);
  for (const path of requests) expect(answers[paths.indexOf(path)]).toEqual({ answered: path });
}

describe("boundary proxies", () => {
  it("carries every member of the three port tables, with its arguments and answer", async () => {
    const ends = connect();
    await crossEvery(
      AUTHORING_PORTS_V1,
      "authoring",
      ends.authoring,
      ends.calls,
      ends.authoring.fence!,
    );
    await ends.serving.startHelm(ends.helm);
    await crossEvery(HELM_PORTS_V1, "helm", ends.helmProxy(), ends.calls, ends.authoring.fence!);
    expect(ends.serving.classifier.configuration).toEqual({
      data: "serving.classifier.configuration",
    });
    // Serving's last close step closes the channel after it answered: the close, not a stop.
    await crossEvery(SERVING_PORTS_V1, "serving", ends.serving, ends.calls, async () => undefined);
    await expect(ends.serving.fence!()).rejects.toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
    });
    await expect(ends.authoring.fence!()).rejects.toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
    });
  });

  it("delivers events in post order, the one-shot members once they settle, and late subscribers the served hold", async () => {
    const ends = connect();
    const heard: AuthoringEventV1[] = [];
    ends.authoring.events.subscribe((event) => heard.push(event));
    const held = { kind: "served", update: { kind: "held", body: { stage: "x" } } } as never;
    const links: AuthoringEventV1 = {
      kind: "program-links",
      links: [{ programId: "orders", sessionId: "chat-1", path: "/p/chat-1.jsonl" }],
    };
    ends.events.post({ kind: "history-changed" });
    ends.events.post(links);
    ends.events.post(held);
    await ends.authoring.fence!();
    expect(heard).toEqual([{ kind: "history-changed" }, links, held]);
    // A subscriber joining now starts from the hold, as a direct one starts from authoring's.
    const late: AuthoringEventV1[] = [];
    ends.authoring.events.subscribe((event) => late.push(event));
    expect(late).toEqual([held]);
    expect(await ends.authoring.controlMembers).toEqual(["status"]);
    ends.wire();
    await expect(ends.authoring.portsWired).resolves.toBeUndefined();
    // An event a clone cannot carry fails the channel: serving's copy never misses one silently.
    expect(() =>
      ends.events.post({ kind: "activity", event: { kind: "note", fn: () => 1 } } as never),
    ).not.toThrow();
    await expect(ends.serving.fence!()).rejects.toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
    });
  });

  it("carries a request's AbortSignal as its abort", async () => {
    let seen: AbortSignal | undefined;
    const ends = connect({
      serving: {
        classifier: {
          configuration: {} as never,
          helpersEnabled: async () => false,
          ask: (_request, signal) => {
            seen = signal;
            return new Promise((_resolve, reject) =>
              signal!.addEventListener("abort", () => reject(signal!.reason)),
            );
          },
        },
      },
    });
    const controller = new AbortController();
    const asked = ends.serving.classifier.ask({} as never, controller.signal);
    await ends.serving.fence!();
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen!.aborted).toBe(false);
    controller.abort();
    await expect(asked).rejects.toMatchObject({ name: "AbortError" });
    expect(seen!.aborted).toBe(true);
  });

  it("carries render evidence's request and signal: an abort ends the wait with its answer", async () => {
    let seen: AbortSignal | undefined;
    const request = { acceptedRecordId: "aprr3_b3:saved", paths: ["src/app.tsx"] };
    const ends = connect({
      serving: {
        renderEvidence: (attachmentId, asked, signal) => {
          seen = signal;
          if (attachmentId === "terminal") return Promise.resolve(undefined);
          expect(asked).toEqual(request);
          return new Promise((resolve) =>
            signal!.addEventListener("abort", () =>
              resolve({ outcome: "not-observed", reason: "timeout" }),
            ),
          );
        },
      },
    });
    await expect(ends.serving.renderEvidence("terminal", request)).resolves.toBeUndefined();
    const controller = new AbortController();
    const asked = ends.serving.renderEvidence("attachment", request, controller.signal);
    await ends.serving.fence!();
    expect(seen!.aborted).toBe(false);
    controller.abort();
    await expect(asked).resolves.toEqual({ outcome: "not-observed", reason: "timeout" });
  });

  it("carries an app request and its signal: the answer is the finished tool result", async () => {
    let seen: AbortSignal | undefined;
    const request = {
      kind: "observe",
      intent: "List open orders",
      route: "/orders?status=open",
    } as const;
    const act = {
      kind: "act",
      intent: "Add milk",
      snapshotId: "pc1",
      steps: [
        { kind: "fill", t: 2, text: "Milk" },
        { kind: "press", key: "Enter" },
      ],
    } as const;
    const refused = appRequestRefusedV1("observe", "stopped-by-user", undefined, {
      from: "/orders",
      visibility: "hidden",
    });
    const ends = connect({
      serving: {
        appRequest: (attachmentId, asked, signal) => {
          seen = signal;
          if (asked.kind === "act") {
            expect([attachmentId, asked]).toEqual(["attachment", act]);
            return Promise.resolve(appRequestRefusedV1("act", "tab-busy"));
          }
          expect(asked).toEqual(request);
          return new Promise((resolve) =>
            signal!.addEventListener("abort", () => resolve(refused)),
          );
        },
      },
    });
    await expect(ends.serving.appRequest("attachment", act)).resolves.toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_APP_OBSERVATION_UNAVAILABLE", repair: { params: { reason: "tab-busy" } } },
      ],
    });
    const controller = new AbortController();
    const asked = ends.serving.appRequest("attachment", request, controller.signal);
    await ends.serving.fence!();
    expect(seen!.aborted).toBe(false);
    controller.abort();
    await expect(asked).resolves.toEqual(refused);
  });

  it("issues an observation's NormFiles again from their source text, issue record and NF", async () => {
    const { observation } = appObservation();
    const { file } = observation.semantic.modules[0]!;
    const ends = connect({
      helm: {
        classifier: (async (member: string) =>
          member === "observe" ? observation : null) as never,
      },
    });
    await ends.serving.startHelm(ends.helm);
    const observe = ends.helmProxy().classifier as unknown as (member: string) => Promise<unknown>;
    const crossed = (await observe("observe")) as typeof observation;
    const module = crossed.semantic.modules[0]!;
    expect(module.file).not.toBe(file);
    expect(authenticatedAuthoredSourceTextOf(module.file)).toBe(APP_SOURCE);
    expect(issuedSpansOfV1(module.file)).toEqual(issuedSpansOfV1(file));
  });

  // Paths of their own: serving's issued files outlive a case.
  const MAIN = "src/crossing/app.tsx";
  const NOTE = "src/crossing/note.tsx";

  it("issues a crossed file once while its NF, source, issue record and imports recur, and again when one changes", async () => {
    const answers = [
      observationOf([
        { path: MAIN, source: APP_SOURCE },
        { path: NOTE, source: NOTE_SOURCE },
      ]),
      // Normalized afresh: equal data in new objects, as a Worker sends each observation.
      observationOf([
        { path: MAIN, source: APP_SOURCE },
        { path: NOTE, source: NOTE_SOURCE },
      ]),
      observationOf([
        { path: MAIN, source: APP_SOURCE },
        { path: NOTE, source: NOTE_SOURCE.replace("later", "sooner") },
      ]),
    ].map(({ observation }) => observation);
    let next = 0;
    const ends = connect({
      helm: {
        classifier: (async (member: string) =>
          member === "observe" ? answers[next++] : null) as never,
      },
    });
    await ends.serving.startHelm(ends.helm);
    const observe = ends.helmProxy().classifier as unknown as (member: string) => Promise<unknown>;
    const received = [];
    const issues = [];
    for (const answer of answers) {
      const { value, issued } = await filesIssued(() => observe("observe"));
      const files = (value as typeof answer).semantic.modules.map(({ file }) => file);
      expect(files.map(authenticatedAuthoredSourceTextOf)).toEqual(
        answer.semantic.modules.map(({ source }) => source),
      );
      received.push(files);
      issues.push(issued);
    }
    const [first, second, third] = received;
    expect(second![0]).toBe(first![0]);
    expect(second![1]).toBe(first![1]);
    expect(third![0]).toBe(first![0]);
    expect(third![1]).not.toBe(first![1]);
    expect(issues).toEqual([2, 0, 1]);
  });

  it("gives a reused file the cold receipt's NF, text and issue record, and refuses what cold refuses", async () => {
    const { observation } = observationOf([{ path: "src/crossing/cold.tsx", source: APP_SOURCE }]);
    const crossed = () =>
      structuredClone(crossObservationV1(observation)) as unknown as {
        semantic: { modules: { file: CrossedFile }[] };
      };
    type CrossedFile = {
      nf: Uint8Array;
      nfId: string;
      source: string;
      issued: Parameters<typeof restoreNormalizedFileV1>[2];
      imports: Parameters<typeof restoreNormalizedFileV1>[3];
    };
    const cold = (data: CrossedFile) =>
      restoreNormalizedFileV1(
        decodeRetainedNfModule(data.nf, data.nfId),
        data.source,
        data.issued,
        data.imports,
      );
    const fileOf = async (value: ReturnType<typeof crossed>) =>
      (await receiveObservationV1(value)).semantic.modules[0]!.file as unknown as NormFile;
    const first = await fileOf(crossed());
    const again = crossed();
    const coldFile = cold(again.semantic.modules[0]!.file);
    const { value: warm, issued } = await filesIssued(() => fileOf(again));
    expect(issued).toBe(0);
    expect(warm).toBe(first);
    expect(warm.nf.id).toBe(coldFile.nf.id);
    expect(warm.imports).toEqual(coldFile.imports);
    expect(authenticatedAuthoredSourceTextOf(warm)).toBe(
      authenticatedAuthoredSourceTextOf(coldFile),
    );
    expect(issuedNormalizationOfV1(warm)).toEqual(issuedNormalizationOfV1(coldFile));
    // Each input the reuse compares, changed to what cold refuses: warm refuses it too.
    const refusals: ((file: CrossedFile) => void)[] = [
      (file) => void (file.source = `${file.source} `),
      (file) => void ((file.issued.spans.at(-1) as { end: number }).end = file.source.length + 1),
      (file) => void ((file.issued.nameRows[0] as { start: number }).start += 1),
    ];
    for (const change of refusals) {
      const changed = crossed();
      change(changed.semantic.modules[0]!.file);
      const refused = (() => {
        try {
          cold(structuredClone(changed.semantic.modules[0]!.file));
        } catch (error) {
          return (error as Error).message;
        }
        throw new Error("cold accepted the changed file");
      })();
      await expect(fileOf(changed)).rejects.toThrow(refused);
    }
    // Cold takes the import manifest as given: a changed one is issued, not the earlier file.
    const imported = crossed();
    const manifest = [{ local: "x", imported: "x", specifier: "./x" }];
    imported.semantic.modules[0]!.file.imports = manifest;
    const reissued = await fileOf(imported);
    expect(reissued).not.toBe(first);
    expect(reissued.imports).toEqual(manifest);
  });

  it("takes one task per newly decoded roster part and per newly issued file, none per reused one, then one for the reused files and one for the facts", async () => {
    const app = { path: "src/crossing/part-app.tsx", source: APP_SOURCE };
    const note = { path: "src/crossing/part-note.tsx", source: NOTE_SOURCE };
    const changedNote = { ...note, source: NOTE_SOURCE.replace("later", "sooner") };
    const known = knownRostersV1();
    const tasks = [];
    for (const modules of [
      [app, note],
      [app, note],
      [app, changedNote],
    ]) {
      const { observation } = observationOf(modules);
      const crossed = structuredClone(crossObservationV1(observation));
      tasks.push(await tasksWhile(() => receiveObservationV1(crossed, known)));
    }
    // Two parts and two files; nothing new; one part and one file; each plus the reused files'
    // task and the facts' task, so the caller resumes in a task of its own.
    expect(tasks).toEqual([6, 2, 4]);
  });

  it("decodes a crossed observation's roster once, at receive, binds its facts to it, and decodes nothing at an address lookup", async () => {
    const { observation, semantic } = appObservation();
    const rows = (kind: string) => semantic.rows.filter((fact) => fact.row.kind === kind);
    const lookups = [...rows("element"), ...rows("declaration")];
    expect(rows("element").length).toBeGreaterThan(2);
    expect(rows("declaration").length).toBeGreaterThan(0);
    const ends = connect({
      helm: {
        classifier: (async (member: string, _session: string, node: unknown) =>
          member === "observe"
            ? observation
            : member === "openCatalog"
              ? { session: "s" }
              : member === "catalog.elementFacts"
                ? { kind: "element", facts: node }
                : member === "catalog.declarationFacts"
                  ? { kind: "declaration", facts: node }
                  : undefined) as never,
      },
    });
    await ends.serving.startHelm(ends.helm);
    const classifier = ends.helmProxy().classifier as unknown as ClassifierAuthoringRequestV1;
    const { host, catalog } = classifierOverAuthoringRequests(classifier);
    const BUILDS = "atlas.authored-site-roster.builds";
    const { value: observed, counts: received } = await counted([BUILDS], () =>
      host.observe({ kind: "project" }, "a", "draft"),
    );
    expect(received).toEqual([1]);
    const facts = observed.semantic!;
    expect(facts.roster.rosterId).toBe(semantic.roster.rosterId);
    facts.rows.forEach((fact, at) => expect(fact.address.ref).toBe(facts.roster.rows[at]!.ref));
    const port = await catalog({ target: { kind: "project" }, observed: observed as never });
    if ("refused" in port) throw new Error(JSON.stringify(port.refused));
    const { counts: looked } = await counted([BUILDS, PARTS], async () => {
      for (const fact of lookups) {
        const read = await (fact.row.kind === "element"
          ? port.elementFacts!(fact.address)
          : port.declarationFacts!(fact.address));
        expect(read).toEqual({
          kind: "node",
          path: "src/app.tsx",
          id: fact.row.contentId,
          occurrence: fact.row.occurrencePath.map((step) => step.index),
        });
      }
    });
    expect(looked).toEqual([0, 0]);
    // An address of another roster is a stale target, not a host fault.
    const stale = await port.elementFacts!({
      ...rows("element")[0]!.address,
      rosterId: observationOf([{ path: "src/other.tsx", source: NOTE_SOURCE }]).semantic.roster
        .rosterId,
    } as never);
    expect(stale).toMatchObject({
      refused: [
        { code: "KST_SOURCE_TARGET_STALE", message: expect.stringContaining("different roster") },
      ],
    });
  });

  it("decodes only the parts a crossed roster changed since the target's last decoded roster, as a cold receive answers", async () => {
    const app = { path: "src/crossing/roster-app.tsx", source: APP_SOURCE };
    const note = { path: "src/crossing/roster-note.tsx", source: NOTE_SOURCE };
    const changedNote = { ...note, source: NOTE_SOURCE.replace("later", "sooner") };
    const first = observationOf([app, note]);
    const changed = observationOf([app, changedNote]);
    const carried = <T extends object>(observation: T) =>
      structuredClone(crossObservationV1(observation));
    // The changed roster's carrier under the first roster's id: a cold decode refuses it.
    const claimed = carried(changed.observation);
    const carrier = claimed.semantic.roster as unknown as Uint8Array;
    const ids = [changed, first].map(({ semantic }) =>
      new TextEncoder().encode(semantic.roster.rosterId),
    );
    expect([carrier[0], carrier.subarray(1, 1 + ids[0]!.length)]).toEqual([ids[0]!.length, ids[0]]);
    carrier.set(ids[1]!, 1);
    const turns = [
      carried(first.observation),
      // Built afresh: equal data in new objects, as a Worker sends each observation.
      carried(observationOf([app, note]).observation),
      carried(changed.observation),
      claimed,
      carried(observationOf([app, changedNote]).observation),
    ];
    const known = knownRostersV1();
    const decoded: number[] = [];
    for (const turn of turns) {
      const cold = await receiveObservationV1(structuredClone(turn)).catch(
        (error: Error) => error.message,
      );
      const { value: warm, counts } = await counted([PARTS], () =>
        receiveObservationV1(turn, known).catch((error: Error) => error.message),
      );
      if (typeof cold === "string") expect(warm).toBe(cold);
      else {
        expect(typeof warm).toBe("object");
        const facts = (warm as typeof cold).semantic;
        expect(facts).toEqual(cold.semantic);
        expect(facts.roster).not.toBe(cold.semantic.roster);
        expect(known.get({ kind: "project" })).toBe(facts.roster);
      }
      decoded.push(counts[0]!);
    }
    // Both modules; neither again; the changed one; the refused claim reuses every part, fails on
    // its id and leaves the known roster; then nothing again.
    expect(decoded).toEqual([2, 0, 1, 0, 0]);
    // Facts that do not fit the decoded roster reject the receipt too.
    const short = carried(changed.observation);
    (short.semantic.rows as unknown[]).pop();
    await expect(receiveObservationV1(short, known)).rejects.toThrow(/rows, their roster/);
  });

  it("keeps the last decoded roster of the 4 targets most recently decoded", () => {
    const { roster } = appObservation().semantic;
    const known = knownRostersV1();
    const program = (programId: string) => ({ kind: "program", programId }) as const;
    const targets = [{ kind: "project" } as const, program("a"), program("b"), program("c")];
    for (const target of targets) known.set(target, roster);
    // A target decoded again is the most recent one: `a`, now the oldest, is dropped.
    known.set({ kind: "project" }, roster);
    known.set(program("d"), roster);
    expect([...targets, program("d")].map((target) => known.get(target) === roster)).toEqual([
      true,
      false,
      true,
      true,
      true,
    ]);
  });

  it("rejects every pending request when the channel fails, and closes the classifier's catalog sessions", async () => {
    const classifier = createClassifierAuthoringRequests({
      host: {} as never,
      programs: () => undefined,
      projectTemplates: () => ({ catalog: async () => ({ list: async () => ["Card"] }) }) as never,
    });
    const ends = connect({
      serving: { attachmentPageStatus: () => new Promise<never>(() => undefined) },
      helm: { classifier, peerFailed: classifier.closeSessions },
    });
    await ends.serving.startHelm(ends.helm);
    const opened = (await ends.helmProxy().classifier!("openCatalog", {
      kind: "project",
      snapshot: {} as never,
    })) as { readonly session: string };
    await expect(ends.helmProxy().classifier!("catalog.list", opened.session)).resolves.toEqual([
      "Card",
    ]);
    const pending = ends.serving.attachmentPageStatus("program", "selection");
    await ends.serving.fence!();
    ends.port.close();
    await expect(pending).rejects.toMatchObject({ code: "KST_RUNTIME_OPERATION_FAILED" });
    // The forwarder stopped with the channel: a later event is not a listener error.
    ends.events.post({ kind: "history-changed" });
    expect(ends.listenerErrors).toEqual([]);
    await expect(classifier("catalog.list", opened.session)).rejects.toThrow(
      `classifier catalog session ${opened.session} is closed`,
    );
  });

  it("admits a late subscriber again after a reset, as a direct one, and not while a release is served or previewed", async () => {
    const ends = connect();
    const subscribe = () => ends.authoring.events.subscribe(() => undefined);
    const served = (kind: string) => ({ kind: "served", update: { kind } }) as never;
    ends.events.post(served("promoted"));
    await ends.authoring.fence!();
    expect(subscribe).toThrow(TypeError);
    ends.events.post(served("reset"));
    await ends.authoring.fence!();
    expect(subscribe).not.toThrow();
    ends.events.post(served("preview"));
    await ends.authoring.fence!();
    expect(subscribe).toThrow(TypeError);
    ends.events.post(served("preview-reverted"));
    await ends.authoring.fence!();
    expect(subscribe).not.toThrow();
  });

  it("holds delivery with KST_AUTHORING_STOPPED when the channel fails outside serving's close; a mutation in flight answers KST_AUTHORING_OUTCOME_UNKNOWN, a read the hold", async () => {
    const never = () => new Promise<never>(() => undefined);
    const ends = connect({ requests: { route: never, control: never as never } });
    const heard: AuthoringEventV1[] = [];
    ends.authoring.events.subscribe((event) => heard.push(event));
    const route = (body: unknown) =>
      ends.authoring.requests.route({
        route: "/__karst/history/commands",
        method: body === null ? "GET" : "POST",
        body,
      } as never);
    const write = route({ kind: "restore_revision" });
    const read = route(null);
    const command = ends.authoring.requests.control("history", {
      kind: "restore_revision",
    } as never);
    const controlReads = [
      ends.authoring.requests.control("status"),
      ends.authoring.requests.control("inspectDatabaseCleanup"),
    ];
    await ends.authoring.fence!();
    ends.port.close();
    await expect(write).rejects.toMatchObject({
      code: "KST_AUTHORING_OUTCOME_UNKNOWN",
      repair: {
        id: "retry-with-same-request-id",
        params: { request: "authoring.requests.route /__karst/history/commands" },
      },
    });
    // A read changed nothing: it answers that authoring stopped.
    await expect(read).rejects.toMatchObject({ code: "KST_AUTHORING_STOPPED" });
    await expect(command).rejects.toMatchObject({
      code: "KST_AUTHORING_OUTCOME_UNKNOWN",
      repair: { params: { request: "authoring.requests.control history" } },
    });
    for (const controlRead of controlReads)
      await expect(controlRead).rejects.toMatchObject({
        code: "KST_AUTHORING_STOPPED",
        repair: { id: "retry-after", params: { reason: "stopped" } },
      });
    // Serving keeps its release, held; a later request is refused without crossing.
    expect(heard.at(-1)).toMatchObject({
      kind: "served",
      update: { kind: "held", body: { diagnostic: { code: "KST_AUTHORING_STOPPED" } } },
    });
    await expect(ends.authoring.checkAttachments({} as never)).rejects.toMatchObject({
      code: "KST_AUTHORING_STOPPED",
      repair: { id: "retry-after", params: { reason: "stopped" } },
    });
    // The Worker's owner names the reason: the hold and later refusals carry it, and a stop that
    // nothing restarts asks for a restart, not a retry.
    ends.servingEnd.stop("crash-loop", "a second death");
    expect(heard.at(-1)).toMatchObject({
      update: {
        kind: "held",
        body: {
          diagnostic: {
            code: "KST_AUTHORING_STOPPED_NOT_RESTARTED",
            repair: { id: "restart-service", params: { reason: "crash-loop" } },
          },
        },
      },
    });
    await expect(ends.authoring.checkAttachments({} as never)).rejects.toMatchObject({
      code: "KST_AUTHORING_STOPPED_NOT_RESTARTED",
      repair: { id: "restart-service", params: { reason: "crash-loop" } },
    });
    // The serving side's own activity reaches serving's subscribers (Helm's feed).
    const note = { kind: "note", component: "x", level: "error", message: "m" } as const;
    ends.servingEnd.announce(note);
    expect(heard.at(-1)).toEqual({ kind: "activity", event: note });
  });

  it("closes its port once when authoring's side ended, on a port that never fires close, and answers coded", async () => {
    // Chrome's port: no `close` when its peer thread ends, and a listened port holds its thread.
    const listeners = new Map<string, Set<(value: unknown) => void>>();
    let closed = 0;
    const port = {
      postMessage: () => undefined,
      on(event: string, listener: (value: unknown) => void) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(listener);
      },
      off: (event: string, listener: (value: unknown) => void) =>
        listeners.get(event)?.delete(listener),
      close: () => closed++,
    };
    const listening = () => [...listeners.values()].reduce((count, set) => count + set.size, 0);
    const failures: string[] = [];
    const servingEnd = openServingEndV1(port as never, (error) => failures.push(error.message));
    const authoring = servingEnd.authoring as unknown as { fence(): Promise<void> };
    const inFlight = authoring.fence();
    expect(listening()).toBeGreaterThan(0);

    servingEnd.ended();
    servingEnd.ended();
    expect({ listening: listening(), closed, failures: failures.length }).toEqual({
      listening: 0,
      closed: 1,
      failures: 1,
    });
    await expect(inFlight).rejects.toMatchObject({ code: "KST_AUTHORING_OUTCOME_UNKNOWN" });
    await expect(authoring.fence()).rejects.toMatchObject({
      code: "KST_AUTHORING_STOPPED",
      repair: { params: { reason: "stopped" } },
    });
  });

  it("fails the channel with the reason its owner gives before the channel saw the failure", async () => {
    const never = () => new Promise<never>(() => undefined);
    const ends = connect({ requests: { control: never as never } });
    const heard: AuthoringEventV1[] = [];
    ends.authoring.events.subscribe((event) => heard.push(event));
    // A status read in flight at the death answers the restart's hold: the page waits for it.
    const status = ends.authoring.requests.control("status");
    await ends.authoring.fence!();
    ends.servingEnd.stop("restarting", "the Worker exited");
    await expect(status).rejects.toMatchObject({
      code: "KST_AUTHORING_STOPPED",
      repair: { id: "retry-after", params: { reason: "restarting" } },
    });
    expect(heard.at(-1)).toMatchObject({
      update: {
        body: {
          diagnostic: {
            code: "KST_AUTHORING_STOPPED",
            repair: { params: { reason: "restarting" } },
          },
        },
      },
    });
    await expect(ends.authoring.fence!()).rejects.toMatchObject({
      code: "KST_AUTHORING_STOPPED",
      repair: { id: "retry-after", params: { reason: "restarting" } },
    });
  });
});
