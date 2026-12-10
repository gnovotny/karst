import { expect, test, vi } from "vitest";
import type { SourceTargetToolObservationV1 } from "@karst/authoring-surface/source-target-tools";
import { createResolveTargetPortV1 } from "@karst/classifier/resolve-target";
import { CLASSIFIER_CONFIGURATION, type ClassifierClient } from "@karst/classifier/client";
import { pageQuestionV1 } from "@karst/classifier/page-targets";
import { routePagesV1 } from "@karst/authoring-surface/route-pages";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";
import { FILE_ROUTE_SOURCES, fileRoutePagesOf } from "./file-route-project-fixture";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot";

test("resolve_target uses full route paths to distinguish two uses of a layout", async () => {
  const semantic = targetSourceFactsV1(
    await fixtureSnapshotV1({
      "src/app.tsx":
        'import { createRouter } from "@solidjs/router"; export function Layout(){return <main/>;} export const Router=createRouter({routes:[{path:"/admin",component:Layout},{path:"/account",component:Layout}]});',
    }),
  )!;
  const basis = { kind: "program" as const, intent: "create" as const, head: null };
  const observation: SourceTargetToolObservationV1 = {
    target: { kind: "program", programId: "routes" },
    basis,
    draftBasis: basis,
    draft: { generation: 0, dirty: false, invalidated: false },
    files: [],
    acceptedFiles: [],
    semantic,
  };
  const ask = vi.fn<ClassifierClient["ask"]>();
  const resolve = createResolveTargetPortV1({
    client: { configuration: CLASSIFIER_CONFIGURATION, ask },
  });
  const admin = await resolve({ observation, request: { description: "/admin", kind: "route" } });
  const account = await resolve({
    observation,
    request: { description: "/account", kind: "route" },
  });
  expect(admin).toMatchObject({
    outcome: "resolved",
    decidedBy: "name",
    matches: [{ kind: "route", address: { fullPath: "/admin", occurrence: [0] } }],
  });
  expect(account).toMatchObject({
    outcome: "resolved",
    decidedBy: "name",
    matches: [{ kind: "route", address: { fullPath: "/account", occurrence: [1] } }],
  });
  expect(admin.matches[0]!.address).not.toEqual(account.matches[0]!.address);
  expect(
    await resolve({
      observation,
      request: { description: JSON.stringify(account.matches[0]!.address), kind: "route" },
    }),
  ).toMatchObject({
    outcome: "resolved",
    decidedBy: "address",
    matches: [{ address: account.matches[0]!.address }],
  });
  await expect(
    resolve({
      observation,
      request: {
        description: JSON.stringify({
          ...account.matches[0]!.address,
          sourceHash: `b3:${"a".repeat(32)}`,
        }),
        kind: "route",
      },
    }),
  ).rejects.toMatchObject({
    code: "KST_SOURCE_TARGET_NOT_FOUND",
    repair: { params: { reason: "stale-address" } },
  });
  expect(ask).not.toHaveBeenCalled();
});

test("a file-route project's pages are resolve_target routes and page-question options", async () => {
  const semantic = targetSourceFactsV1(
    await fixtureSnapshotV1(FILE_ROUTE_SOURCES, {
      routing: { directory: "src/routes", pages: "files" },
      filePages: await fileRoutePagesOf(FILE_ROUTE_SOURCES),
    }),
  )!;
  const basis = { kind: "program" as const, intent: "create" as const, head: null };
  const observation: SourceTargetToolObservationV1 = {
    target: { kind: "program", programId: "pages" },
    basis,
    draftBasis: basis,
    draft: { generation: 0, dirty: false, invalidated: false },
    files: [],
    acceptedFiles: [],
    semantic,
  };
  const ask = vi.fn<ClassifierClient["ask"]>();
  const resolve = createResolveTargetPortV1({
    client: { configuration: CLASSIFIER_CONFIGURATION, ask },
  });
  const edit = await resolve({
    observation,
    request: { description: "/people/:id/edit", kind: "route" },
  });
  expect(edit).toMatchObject({
    outcome: "resolved",
    decidedBy: "name",
    matches: [
      {
        kind: "route",
        module: { path: "src/routes/people/[id]/edit.tsx" },
        address: { fullPath: "/people/:id/edit" },
      },
    ],
  });
  expect(
    await resolve({
      observation,
      request: { description: JSON.stringify(edit.matches[0]!.address), kind: "route" },
    }),
  ).toMatchObject({
    outcome: "resolved",
    decidedBy: "address",
    matches: [{ address: edit.matches[0]!.address }],
  });
  expect(ask).not.toHaveBeenCalled();

  const question = pageQuestionV1(
    routePagesV1(semantic),
    "/people/1/edit",
    CLASSIFIER_CONFIGURATION.maxChoiceOptions,
  )!;
  expect(Object.values(question.labels)).toEqual(
    expect.arrayContaining(["/about", "/cart", "/people/:id/edit"]),
  );
});
