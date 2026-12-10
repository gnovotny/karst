// @vitest-environment jsdom
import { installedEcosystem } from "./fixtures/installed-ecosystem";
import { createRequire } from "node:module";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { describe, expect, it, vi } from "vitest";

import {
  bindProgramClientSuccessor,
  type ProgramClientImagePort,
} from "@karst/client-runtime/program-client-binding";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import { asReleaseImageId } from "@karst/atlas";
import {
  assembleProgram,
  type ProgramAssemblyPorts,
} from "../../../project-service/src/program-assembly";
import { issueProgramClientSuccessor } from "../../../project-service/src/program-client-successor-issuer";
import { savedBasis } from "../../../project-service/test/helpers/program-basis-port";
import * as specifier from "../../src/programs/index";
import { conversations } from "../../src/conversations";
import { installClientExecution } from "../../src/image/install";
import { Program as LibraryProgram } from "../../src/image/program";

// Exercise the production assembly → issuer → DOM mount path. History and the
// retained-publication port supply exact host evidence; release bundling is not
// part of this test. The package function is the installed catalog dependency.
const { clsx } = createRequire(
  createRequire(import.meta.url).resolve("../../../catalog/package.json"),
)("clsx");
const IMAGE = asReleaseImageId(`b3:${"1".repeat(32)}`);
const BASE = `b3:${"2".repeat(32)}`;
const ECOSYSTEM = `b3:${"3".repeat(32)}`;
const selector = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as const;
const file = {
  path: "karst-programs/packages/Main.tsx",
  source:
    'import { clsx } from "clsx";\nexport default function Main() { return <b class={clsx("a", "b")}>package</b>; }\n',
};

function ports(inEcosystem = true): ProgramAssemblyPorts {
  return {
    records: {
      program: { readCatalogRecords: async () => new Map() },
      project: { readCatalogRecords: () => new Map() },
    },
    history: {
      loadAcceptedRevision: async () =>
        ({
          kind: "loaded",
          work: {},
          value: {
            ...selector,
            admissionConfiguration: {
              defaultExecutor: { client: "esm", server: "esm" },
              interpreterProfile: "relaxed",
              ssr: false,
              candidateDiscoveryMode: "nf",
            },
          },
          material: {
            source: { revision: 1, files: [] },
            deliveryIntent: { clientArtifactId: IMAGE },
          },
        }) as never,
    },
    dependencies: {
      dependsOn: (specifier, projection) => specifier === "clsx" && projection === "client",
    },
    hostAuthority: async () => ({
      clientLibraryId: BASE,
      clientEcosystem: new Map(inEcosystem ? [["clsx", ECOSYSTEM]] : []),
      serverModules: {},
    }),
    servedServerModules: async () => new Set(),
  };
}

it("admits and mounts an installed package through its exact ecosystem instance", async () => {
  const authority = ports();
  const result = await assembleProgram(
    { programId: "packages", files: [file], selector },
    authority,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  expect(result.material.sharedProfiles.client.hostBindings).toMatchObject([
    {
      specifier: "clsx",
      exportName: "clsx",
      installedLibraryId: ECOSYSTEM,
      adapter: "relaxed-live/v1",
    },
  ]);
  const issued = await issueProgramClientSuccessor(
    {
      revision: {
        revisionId: `mpr1_b3:${"c".repeat(32)}`,
        baseRevisionId: null,
        material: result.material,
      },
      occurrence: await authority.history.loadAcceptedRevision(selector),
    },
    { bases: savedBasis(result.basis) },
  );
  if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
  const store = installClientExecution();
  const packageCall = vi.fn(clsx);
  const image = (
    id: string,
    namespace: Readonly<Record<string, unknown>>,
  ): ProgramClientImagePort => ({
    current: () => ({
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: BASE,
      library: { ...solid, ...web },
      ecosystem: installedEcosystem(
        { clsx: id, "unrelated-package": id === ECOSYSTEM ? BASE : ECOSYSTEM },
        { clsx: namespace, "unrelated-package": {} },
      ),
    }),
    resolveExport: () => ({ status: "module-missing" }),
    onSuperseded: () => () => {},
    hostDiagnostic: () => undefined,
  });
  const container = document.body.appendChild(document.createElement("section"));
  const failures: unknown[] = [];
  const message = issued.successor({ basis: null });
  try {
    // Another specifier having the expected ID must not satisfy this library binding.
    const wrongImage = bindProgramClientSuccessor(message, {
      image: image(BASE, { clsx: packageCall }),
    });
    expect(wrongImage).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
          repair: { params: { reason: "library-unavailable" } },
        },
      ],
    });
    const missingExport = bindProgramClientSuccessor(message, { image: image(ECOSYSTEM, {}) });
    expect(missingExport).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_CLIENT_BINDING_MISSING",
          repair: { params: { reason: "export-missing" } },
        },
      ],
    });
    const mounted = await mountProgramClient(message, {
      image: image(ECOSYSTEM, { clsx: packageCall }),
      container,
      onFailure: (failure) => failures.push(failure),
    });
    if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
    try {
      solid.flush();
      expect(container.querySelector("b")?.className).toBe("a b");
      expect(container.textContent).toBe("package");
      expect(packageCall).toHaveBeenCalledWith("a", "b");
      expect(failures).toEqual([]);
    } finally {
      mounted.mount.dispose();
    }
  } finally {
    store.dispose();
    container.remove();
  }
});

it("refuses an installed dependency absent from the admitted ecosystem bundle", async () => {
  const result = await assembleProgram(
    { programId: "packages", files: [file], selector },
    ports(false),
  );
  expect(result).toMatchObject({
    ok: false,
    diagnostics: [
      {
        code: "KST_PROGRAM_IMPORT_NOT_BINDABLE",
        repair: { params: { reason: "client-package-unsupported", specifier: "clsx" } },
      },
    ],
  });
});

// Program source imports the conversation API and the chats from the application's `karst/chat`
// instance, and a mount inside the program hands out a handle with `conversation` through the
// application's `karst/programs` runtime component.
describe("Program source and karst/chat", () => {
  const MP = "karst/programs";
  const CONVERSATIONS = "karst/chat";
  const CONVERSATIONS_ECOSYSTEM = `b3:${"4".repeat(32)}`;
  const chat = {
    path: "karst-programs/chat/Main.tsx",
    source: `import { Program, type ProgramHandle } from "karst/programs";
import { CompactChat, conversations } from "karst/chat";
import { createSignal } from "solid-js";
export default function Main() {
  const [inner, setInner] = createSignal<ProgramHandle>();
  return <section><Program name="inner" ref={setInner} fallback={<i>empty</i>} /><CompactChat conversation={inner()?.conversation} /><b>{typeof conversations.open}</b></section>;
}
`,
  };
  /** The application's `karst/chat` instance: its `CompactChat` shows which conversation it was given. */
  const chatSpecifier = {
    conversations,
    CompactChat: (props: { conversation: unknown }) => () =>
      props.conversation === undefined
        ? null
        : Object.assign(document.createElement("p"), {
            className: "program-chat",
            textContent: "program chat",
          }),
  };
  /** The application imports `karst/programs` and, with `conversationsInEcosystem`, `karst/chat`. */
  const withSpecifier = (conversationsInEcosystem: boolean): ProgramAssemblyPorts => {
    const base = ports();
    return {
      ...base,
      dependencies: {
        dependsOn: (specifier, projection) =>
          (specifier === MP || specifier === CONVERSATIONS || specifier === "solid-js") &&
          projection === "client",
      },
      hostAuthority: async () => ({
        clientLibraryId: BASE,
        clientEcosystem: new Map([
          [MP, ECOSYSTEM],
          ...(conversationsInEcosystem ? [[CONVERSATIONS, CONVERSATIONS_ECOSYSTEM] as const] : []),
        ]),
        serverModules: {},
      }),
    };
  };

  it("admits with the application's import, mounts, and the inner mount's handle carries conversation", async () => {
    const authority = withSpecifier(true);
    const result = await assembleProgram({ programId: "chat", files: [chat], selector }, authority);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    expect(
      result.material.sharedProfiles.client.hostBindings
        .filter((row) => row.specifier === MP || row.specifier === CONVERSATIONS)
        .map((row) => `${row.specifier}#${row.exportName}`)
        .sort(),
    ).toEqual(["karst/chat#CompactChat", "karst/chat#conversations", "karst/programs#Program"]);
    const issued = await issueProgramClientSuccessor(
      {
        revision: {
          revisionId: `mpr1_b3:${"d".repeat(32)}`,
          baseRevisionId: null,
          material: result.material,
        },
        occurrence: await authority.history.loadAcceptedRevision(selector),
      },
      { bases: savedBasis(result.basis) },
    );
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));

    const slot = globalThis as Record<PropertyKey, unknown>;
    const sources: { programId(): string | null }[] = [];
    slot[Symbol.for("karst.programs.provider.v7")] = {
      revision: 7,
      Program: LibraryProgram,
    };
    slot[Symbol.for("karst.conversations.v1")] = {
      revision: 3,
      conversations: {
        open: async () => {
          throw new Error("not opened");
        },
        list: async () => [],
      },
      followRun: () => () => {},
      questionMount() {
        throw new TypeError("not issued");
      },
      programConversation(source: { programId(): string | null }) {
        sources.push(source);
        return {
          id: undefined,
          state: {},
          send: async () => ({ ok: true, queued: false }),
          cancel: async () => ({ ok: true }),
          close() {},
        };
      },
    };
    const store = installClientExecution();
    const image: ProgramClientImagePort = {
      current: () => ({
        releaseImageId: IMAGE,
        installation: store,
        revealGeneration: 0,
        libraryId: BASE,
        library: { ...solid, ...web },
        ecosystem: installedEcosystem(
          { [MP]: ECOSYSTEM, [CONVERSATIONS]: CONVERSATIONS_ECOSYSTEM },
          { [MP]: specifier, [CONVERSATIONS]: chatSpecifier },
        ),
      }),
      resolveExport: () => ({ status: "module-missing" }),
      onSuperseded: () => () => {},
      hostDiagnostic: () => undefined,
    };
    const container = document.body.appendChild(document.createElement("section"));
    const failures: unknown[] = [];
    try {
      const mounted = await mountProgramClient(issued.successor({ basis: null }), {
        image,
        container,
        onFailure: (failure) => failures.push(failure),
      });
      if (!mounted.ok) throw new Error(JSON.stringify(mounted.diagnostics));
      try {
        await vi.waitFor(() => {
          solid.flush();
          expect(container.querySelector("p.program-chat")?.textContent).toBe("program chat");
        });
        expect(container.querySelector("b")?.textContent).toBe("function");
        expect(sources).toHaveLength(1);
        expect(sources[0]!.programId()).toBeNull();
        expect(failures).toEqual([]);
      } finally {
        mounted.mount.dispose();
      }
    } finally {
      store.dispose();
      container.remove();
      delete slot[Symbol.for("karst.programs.provider.v7")];
      delete slot[Symbol.for("karst.conversations.v1")];
    }
  });

  it("refuses KST_PROGRAM_IMPORT_NOT_BINDABLE when the application does not import karst/chat (known limitation)", async () => {
    const result = await assembleProgram(
      { programId: "chat", files: [chat], selector },
      withSpecifier(false),
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMPORT_NOT_BINDABLE",
          repair: { params: { reason: "client-package-unsupported", specifier: CONVERSATIONS } },
        },
      ],
    });
  });
});
