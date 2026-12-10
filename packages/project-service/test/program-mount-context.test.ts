import { describe, expect, it, vi } from "vitest";
import { normalizeProjectModules } from "@karst/nf-transform";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences.js";
import { programMountSitesV1 } from "@karst/client-compiler/source-only";
import {
  listProgramMountTargets,
  programMountContextMessage,
  PROGRAM_MOUNT_SOURCE_MAX_BYTES,
  resolveProgramMountContext,
} from "../src/program-mount-context.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const UTF8 = new TextEncoder();
const selector = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
} as const;
async function accepted(source: string) {
  const path = "app/Actions.tsx";
  const project = await normalizeProjectModules([{ path, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "context",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${"c".repeat(32)}`,
  });
  const loadAcceptedRevision = vi.fn(
    async () =>
      ({
        kind: "loaded",
        value: { ...selector, authoredSites: { rosterId: roster.rosterId } },
        material: {
          source: { files: [{ path, bytes: UTF8.encode(source) }] },
          normalized: {
            material: project.files.map((file) => ({
              kind: "module",
              id: file.nf.id,
              bytes: encodeRetainedNfModule(file.nf),
            })),
            nodes: project.files.map((file) => ({
              kind: "leaf",
              value: { kind: "module", path: file.path, nfId: file.nf.id },
            })),
          },
        },
      }) as never,
  );
  const history = {
    loadAcceptedRevision,
    loadAuthoredSiteRoster: vi.fn(
      async () => ({ kind: "loaded", value: selector, roster }) as never,
    ),
  };
  return { path, history, sites: programMountSitesV1(project.files, roster) };
}
const source =
  'import { Program } from "karst/programs"; export function App(props: any) { return <><Program name="archive" props={{ order: props.order, onDone: props.close }}/><Program name={props.name} props={{ value: 2 }}/></>; }';

describe("accepted application program mount context", () => {
  it("resolves the exact accepted source and full props expression, sharing one enumeration with literal target listing", async () => {
    const { history, sites, path } = await accepted(source);
    const context = await resolveProgramMountContext(history, selector, sites[0]!.address);
    expect(context).toEqual({
      modulePath: path,
      moduleSource: source,
      propsExpression: "{ order: props.order, onDone: props.close }",
    });
    expect(programMountContextMessage(context!)).toContain(source);
    expect(await listProgramMountTargets(history, selector)).toEqual([
      {
        name: "archive",
        modulePath: path,
        propsExpression: context!.propsExpression,
        programId: null,
      },
    ]);
    expect(history.loadAcceptedRevision).toHaveBeenCalledTimes(1);
    expect(
      await resolveProgramMountContext(history, selector, {
        ...sites[0]!.address,
        siteId: "s99999",
      } as never),
    ).toBeNull();
    await expect(
      resolveProgramMountContext(
        history,
        { ...selector, acceptedRecordId: `aprr3_b3:${"d".repeat(32)}` },
        sites[0]!.address,
      ),
    ).rejects.toThrow("another occurrence");
  });

  it("bounds the full UTF8 message when source or props expressions exceed the bound", async () => {
    for (const body of [
      source + "\n/*" + "界".repeat(12000) + "*/",
      source.replace(
        "{ order: props.order, onDone: props.close }",
        '{ value: "' + "界".repeat(12000) + '" }',
      ),
    ]) {
      const { history, sites } = await accepted(body);
      const context = (await resolveProgramMountContext(history, selector, sites[0]!.address))!;
      const message = programMountContextMessage(context);
      expect(UTF8.encode(message).byteLength).toBeLessThanOrEqual(PROGRAM_MOUNT_SOURCE_MAX_BYTES);
      expect(context.moduleSource).toBeNull();
      if (body.includes('value: "')) {
        expect(context.propsExpression).toBeNull();
        expect(context.propsExpressionOmitted).toBe(true);
      }
    }
  });

  it("excludes names shadowed by spreads, computed names and invalid literal names from the list", async () => {
    const { history, sites } = await accepted(
      source.replace(
        'name="archive" props={{ order: props.order, onDone: props.close }}',
        'name="archive" props={{ stale: 1 }} {...props}',
      ),
    );
    expect(sites[0]!.propsExpression).toBeNull();
    expect(await listProgramMountTargets(history, selector)).toEqual([]);
    const invalid = await accepted(
      source.replace('name="archive"', 'name="' + "a".repeat(129) + '"'),
    );
    expect(await listProgramMountTargets(invalid.history, selector)).toEqual([]);
  });
});
