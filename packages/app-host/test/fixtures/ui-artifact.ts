import { hashCanonicalId } from "@karst/crypto";
import {
  admitUiPlanV1, authoredSiteRoster, admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf, encodeUiArtifactV1,
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
} from "@karst/atlas";
import type { VersionArtifact } from "../../src/artifact.js";
import { TEST_EMITTER_ABI } from "./test-emitter-abi.js";

const encoder = new TextEncoder();
const hash = (text: string) => hashCanonicalId("b3:", encoder.encode(text));
const source = "export default function Page() { return null; }\n";
const ref = { container: { kind: "module" as const, modulePath: "app.tsx" }, siteId: "s0" };
const roster = authoredSiteRoster({ revision: 1, head: {
  sessionId: "ui-pieces", walEpoch: "e", seq: 0, projectId: `npr2_b3:${hash("project").slice(3)}`,
}, rows: [{
  kind: "declaration", nfKind: "ComponentDecl", ref, sourceParent: null,
  occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
  contentId: hash("Page"), span: { start: 0, end: 90 },
  declarations: [{ scope: "module", modulePath: "app.tsx", localName: "Page" }],
}] });
const native = nativeSolidDataOperationsEntryBytesOf(admitNativeSolidDataOperationsArtifact({ revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [], queries: [], actions: [], reads: [], activeView: [], exports: [],
  router: { rootRouteId: "root", routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }] },
  routes: [{ routeId: "root", pathContract: "/" }],
}));

/** Two revisions share every UI body; only their compiler-input metadata changes. */
export function uiPieceArtifact(version: string): VersionArtifact {
  const server = { entryKey: "uiModules/server.js", exportName: "default", declarationSlot: "app.tsx#Page" };
  return {
    v: version, tenantId: "ui-piece-test", emitterAbi: TEST_EMITTER_ABI,
    routes: [], residue: [], nfProto: Uint8Array.of(0), nativeSolidDataOperations: native,
    uiArtifact: encodeUiArtifactV1({
      plan: admitUiPlanV1({
        revision: 1, sourceRosterId: roster.rosterId, compilerInputId: hash(version),
        nativeDataDigest: hashCanonicalId("b3:", native), entry: { server, client: null },
        modules: [{ entryKey: server.entryKey, digest: hash(source), side: "server" }],
        sites: [{ site: ref, placement: "server", initial: "ssr", server, client: null,
          errorOwner: null, recovery: "authored-error", queryUseSiteIds: [], reasons: [] }],
        slots: [], regions: [], routeIds: ["root"], queryUseSiteIds: [],
        renderAuthority: "permissive-node-managed-reads", retention: "ineligible",
      }), sourceRoster: roster, serverModules: { [server.entryKey]: source },
    }),
  };
}
