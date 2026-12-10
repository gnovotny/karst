// @vitest-environment jsdom
import { installedEcosystem } from "./fixtures/installed-ecosystem";
/**
 * Record links from interpreted program source. A program mounts in the document
 * realm, so its `karst/catalog` `recordHref` (the installed ecosystem namespace) reads the
 * record routes the document's revision published, and follows a successor without remounting.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import type {
  ProgramClientImagePort,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import { asReleaseImageId, type NativeRouterOutput } from "@karst/atlas";

import * as recordRoutes from "../../../catalog/src/solid/record-routes";
import { acceptedSourceAuthorImportableMembership } from "../../../authoring/src/accepted-source-membership";
import {
  publishRecordRoutesV1,
  retractRecordRouteMapV1,
} from "../../src/image-shared/record-routes";
import { installClientExecution } from "../../src/image/install";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_ECOSYSTEM_ID,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"6".repeat(32)}`);
const LIBRARY = Object.freeze({ ...solidWeb, ...solid }) as unknown as Readonly<
  Record<string, unknown>
>;
const PROGRAM = `import { recordHref } from "karst/catalog";
export default function Main() { return <a class="person" href={recordHref("people", "p 1")}>person</a>; }
`;

const rows = (path: string): NativeRouterOutput => ({
  rootRouteId: "root",
  routes: [
    { routeId: "root", pathContract: "/", children: ["person"], preloadQueryUseSiteIds: [] },
    {
      routeId: "person",
      pathContract: path,
      children: [],
      preloadQueryUseSiteIds: [],
      record: "people",
    },
  ],
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  flush();
  document.body.replaceChildren();
});

describe("record links in a program", () => {
  it("reads the document's record routes and follows a successor in place", async () => {
    const store = installClientExecution();
    cleanups.push(() => store.dispose());
    const installed: ProgramClientInstalledImage = {
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: LIBRARY,
      ecosystem: installedEcosystem(
        { "karst/catalog": PROGRAM_CLIENT_ECOSYSTEM_ID },
        { "karst/catalog": recordRoutes as unknown as Readonly<Record<string, unknown>> },
      ),
    };
    const image: ProgramClientImagePort = {
      current: () => installed,
      resolveExport: (installation, modulePath, exportName) =>
        resolveClientImageExport(installation as typeof store, modulePath, exportName),
      onSuperseded: () => () => undefined,
      hostDiagnostic: clientHostDiagnostic,
    };
    // The document's revision published its native rows (island reveal or client-owned boot).
    const published = publishRecordRoutesV1(rows("/people/:id"));
    cleanups.push(() => retractRecordRouteMapV1(published));
    const container = document.body.appendChild(document.createElement("section"));
    const { bytes } = await programClientSuccessorFor({
      app: {},
      programPath: "karst-programs/demo/Main.tsx",
      program: PROGRAM,
      image: IMAGE,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    });
    const result = await mountProgramClient(bytes, {
      image,
      container,
      onFailure: () => undefined,
    });
    if (!result.ok) throw new Error(`mount refused: ${JSON.stringify(result.diagnostics)}`);
    cleanups.push(() => result.mount.dispose());
    flush();
    const link = container.querySelector("a.person");
    expect(link?.getAttribute("href")).toBe("/people/p%201");

    const successor = publishRecordRoutesV1(rows("/staff/:id"));
    cleanups.push(() => retractRecordRouteMapV1(successor));
    flush();
    expect(container.querySelector("a.person")).toBe(link);
    expect(link?.getAttribute("href")).toBe("/staff/p%201");
  });
});
