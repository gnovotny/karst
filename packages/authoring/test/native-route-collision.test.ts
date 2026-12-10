import { expect, test } from "vitest";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";

const project = (routes: string) => [
  {
    path: "src/App.tsx",
    source: `import { createRouter } from "@solidjs/router"; export function App(){return <main/>;} const Router=createRouter({routes:${routes}}); export default function Main(){return <Router>{(props)=>props.children}</Router>;}`,
  },
];
const derive = async (routes: string) => {
  const sources = project(routes);
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "route-collision", activationId: "route-collision" },
  });
  const witness = derived.nativeSolidDataCompileWitness!;
  return deriveNativeRouterTreeFromWitness({ witness });
};

test("the project gate refuses separate hand-written rows sharing a full URL", async () => {
  await expect(
    derive('[{path:"/tasks",component:App},{path:"/tasks",component:App}]'),
  ).rejects.toMatchObject({
    code: "KST_SOURCE_OPERATION_INAPPLICABLE",
    repair: { params: { reason: "placement", detail: expect.stringContaining("/tasks") } },
  });
});

test("nested paths collide with the equivalent top-level full path", async () => {
  await expect(
    derive(
      '[{path:"/admin",component:App,children:[{path:"/tasks",component:App}]},{path:"/admin/tasks",component:App}]',
    ),
  ).rejects.toMatchObject({ code: "KST_SOURCE_OPERATION_INAPPLICABLE", fullPath: "/admin/tasks" });
});

test("pathless layout ancestors and their index child form one permitted branch", async () => {
  await expect(
    derive('[{path:"/admin",component:App,children:[{path:"",component:App}]}]'),
  ).resolves.toBeDefined();
});

test.each([
  ["/Tasks", "/tasks"],
  ["/Tasks/:id", "/tasks/:slug"],
  ["/tasks/:id", "/tasks/:slug"],
  ["/tasks/:id?", "/tasks/:slug?"],
  ["/tasks/*rest", "/tasks/*tail"],
])("the gate refuses equivalent patterns %s and %s", async (first, second) => {
  await expect(
    derive(`[{path:"${first}",component:App},{path:"${second}",component:App}]`),
  ).rejects.toMatchObject({ code: "KST_SOURCE_OPERATION_INAPPLICABLE", fullPath: second });
});

test("nested parameter names do not distinguish matching full paths", async () => {
  await expect(
    derive(
      '[{path:"/tasks",children:[{path:":id",component:App}]},{path:"/tasks/:slug",component:App}]',
    ),
  ).rejects.toMatchObject({ code: "KST_SOURCE_OPERATION_INAPPLICABLE", fullPath: "/tasks/:slug" });
});

test("parameter patterns retain distinct static prefixes", async () => {
  await expect(
    derive('[{path:"/tasks/:id",component:App},{path:"/tasks-2/:slug",component:App}]'),
  ).resolves.toBeDefined();
});
