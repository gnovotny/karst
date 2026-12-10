// @vitest-environment jsdom
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";
import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
import { describe, expect, it } from "vitest";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { normalizeProjectModules } from "@karst/nf-transform";
import { authoredSiteRefKey } from "@karst/atlas";
import {
  defineInterpretedSlots,
  interpretedGraphOf,
} from "@karst/client-runtime/application-client";
import {
  createClientInterpreterInstance,
  installInterpreterInstance,
} from "@karst/client-runtime/shared-client-adapter";
import { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { clientInputForRevision } from "../src/compile/client-input";
import { transformDeclaration } from "../src/compile/identity-transform";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { programMountSitesV1 } from "../src/compile/program-sites";

const native = Object.freeze({ ...web, ...solid });
const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const SOURCE =
  'import { Program as Mount } from "karst/programs"; export default function App(props: { value: string }) { return <main><Mount name="first" props={{ value: props.value }}/><Mount name={props.value} props={{ value: props.value }}/></main>; }';
const unexpected = (): never => {
  throw new Error("unexpected host port use");
};
/**
 * Install the issued program from its record and units. `mount` is the installed `Program`
 * and, so a local shadow renders through the same observer, `solid-js`'s `Show`.
 */
async function installed(input: Awaited<ReturnType<typeof source>>, mount: unknown) {
  const preparedRecord = prepareApplicationClient({
    project: input.project,
    defaults,
    ssr: false,
    entry: `${input.path}#App`,
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: {
      declarations: [],
      recordNames: new Map(),
      fileRemaps: new Map(),
      authoredSiteRoster: input.roster,
    } as unknown as InterpretedClientTransportV1,
  });
  if (preparedRecord === undefined) throw new Error("NF record absent");
  const prepared = preparedRecord;
  const store = { routerNotFound: nativeRouterNotFoundV1 };
  const install = await installInterpreterInstance({
    kind: "application",
    recordId: prepared.id,
    record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
    units: new Map(
      [...prepared.units.values()].map((row) => [
        row.id,
        decodeNfUnitV1(row.bytes, { verify: "issuer" }),
      ]),
    ),
    library: native,
    importLibrary: async (binding) =>
      binding.specifier === "karst/programs" ? { Program: mount } : { ...native, Show: mount },
    store,
    ref: unexpected,
  });
  defineInterpretedSlots(
    install.successor,
    { _$define: () => {} },
    Object.freeze({
      bindServerOperation: unexpected,
      bindManagedRouterAction: unexpected,
      bindNativeRouterQuery: unexpected,
    }),
  );
  return { prepared: install.prepared, application: interpretedGraphOf(store).handle };
}
async function source(source = SOURCE, path = "app/main.tsx") {
  const project = await normalizeProjectModules([{ path, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "mount-sites",
    walEpoch: "epoch",
    seq: 0,
    projectId,
  });
  return { project, roster, path };
}

describe("application program mount authored sites", () => {
  it("enumerates full props expressions and only literal names, and stamps distinct compiled sites", async () => {
    const { project, roster } = await source();
    const sites = programMountSitesV1(project.files, roster);
    expect(sites.map((site) => site.literalName)).toEqual(["first", null]);
    expect(sites.map((site) => site.propsExpression)).toEqual([
      "{ value: props.value }",
      "{ value: props.value }",
    ]);
    expect(new Set(sites.map((site) => authoredSiteRefKey(site.address))).size).toBe(2);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId,
      authoredSiteRoster: roster,
    });
    const declaration = input.declarations.find((row) => row.def === "app/main.tsx#App")!;
    const output = transformDeclaration({
      ...declaration,
      slotIds: new Set(input.declarations.map((row) => row.def)),
    });
    expect(output.code.match(/__karstProgramSite/g)).toHaveLength(2);
    for (const site of sites) expect(output.code).toContain(`siteId: "${site.address.siteId}"`);
  });

  it("re-stamps a moved module and ignores a local component with the same spelling", async () => {
    const before = await source();
    const after = await source(SOURCE, "app/action.tsx");
    expect(
      programMountSitesV1(after.project.files, after.roster).map((site) => site.modulePath),
    ).toEqual(["app/action.tsx", "app/action.tsx"]);
    expect(programMountSitesV1(before.project.files, before.roster)[0]!.address).not.toEqual(
      programMountSitesV1(after.project.files, after.roster)[0]!.address,
    );
    const local = await source(
      "function Program() { return <p/>; } export default function App() { return <Program/>; }",
    );
    expect(programMountSitesV1(local.project.files, local.roster)).toEqual([]);
  });

  it("does not stamp an interpreted local shadow of the imported mount", async () => {
    const input = await source(
      'import { Program as Mount } from "karst/programs"; import { Show } from "solid-js"; export function Real() { return <Mount name="real"/>; } export default function App() { const Mount = Show; return <main><Real/><Mount when={true}/></main>; }',
    );
    const sites = programMountSitesV1(input.project.files, input.roster);
    expect(sites).toHaveLength(1);
    const observed: unknown[] = [];
    const Component = (props: Record<string, unknown>) => {
      observed.push(props["__karstProgramSite"]);
      return document.createElement("span");
    };
    const { application } = await installed(input, Component);
    const dispose = web.render(
      () => application.view(`${input.path}#App`, {}) as Element,
      document.createElement("div"),
    );
    expect(observed).toEqual([sites[0]!.address, undefined]);
    dispose();
    application.dispose();
  });

  it("stamps equal interpreted occurrences separately while program adapter mounts stay unstamped", async () => {
    const input = await source(SOURCE.replace("name={props.value}", 'name="first"'));
    const observed: unknown[] = [];
    const Mount = (props: Record<string, unknown>) => {
      observed.push(props["__karstProgramSite"]);
      return document.createElement("span");
    };
    const { prepared, application } = await installed(input, Mount);
    const host = document.createElement("div");
    const dispose = web.render(
      () => application.view(`${input.path}#App`, { value: "context" }) as Element,
      host,
    );
    expect(observed).toEqual(
      programMountSitesV1(input.project.files, input.roster).map((site) => site.address),
    );
    dispose();
    application.dispose();
    observed.length = 0;
    const program = createClientInterpreterInstance({
      web: prepared.web,
      execution: prepared.execution,
      hostRegistry: prepared.registry,
      multipleViews: true,
      view: prepared.view,
      profile: prepared.profile,
      identity: { activationId: "program", revisionId: "program" },
      resolveEnvironment: () => {
        throw new Error("unexpected environment read");
      },
      resolveExternal: () => {
        throw new Error("unexpected external read");
      },
      onFailure: (failure) => {
        throw failure.cause ?? failure.diagnostic;
      },
    });
    if (!program.ok) throw program.failure.cause ?? program.failure.diagnostic;
    const programDispose = web.render(
      () => program.instance.render(`${input.path}#App`, { value: "context" }, {}) as Element,
      host,
    );
    expect(observed).toEqual([undefined, undefined]);
    programDispose();
    program.instance.dispose();
  });
});
