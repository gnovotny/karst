import { nativeFactsViewV1, type NativeFactsProjectV1 } from "@karst/nf-transform";

/**
 * The native-fact view's resolved rows of every module, as plain data. Warm and cold snapshots
 * of the same source materialize equal rows (facts are a function of the
 * current NF).
 */
export function nativeFactRowsV1(project: NativeFactsProjectV1): unknown {
  const view = nativeFactsViewV1(project);
  const roots = view.serverRoots();
  return JSON.parse(
    JSON.stringify({
      modules: Object.fromEntries(
        project.files.map(({ path }) => [
          path,
          {
            references: view.references(path),
            calls: view.calls(path),
            argumentSites: view.argumentSites(path),
            serverFunctions: view.serverFunctions(path),
            actionMembers: view.actionMembers(path),
            routes: view.routes(path),
            directives: view.directives(path),
            renderEdges: view.renderEdges(path),
            violations: view.violations(path),
            reads: [...view.reads(path)].sort(),
          },
        ]),
      ),
      serverRoots: { invocation: roots.invocation, query: roots.query },
    }),
  );
}
