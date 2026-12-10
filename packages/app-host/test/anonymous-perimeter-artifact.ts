import type { Signature } from "@karst/nf-effects";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { encodeToString, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";
import { nativeModuleProjection } from "./fixtures/native-module.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { hashCanonicalId } from "@karst/crypto";

import type { AssetEntry, VersionArtifact } from "../src/artifact.js";

const CARRIER_SOURCE = `
function isSignedIn(me) { return me !== null; }
`;

const MODULE_SOURCE = `export function create(args) { return { created: args }; }
export function rebuild(args) { return { rebuilt: args }; }
`;

const signature = (name: string): Signature => ({ name, effects: [] });

function asset(path: string, body: string, contentType: AssetEntry["contentType"]): AssetEntry {
  const bytes = Buffer.from(body, "utf8");
  return {
    path,
    contentType,
    bytesBase64: bytes.toString("base64"),
    contentId: hashCanonicalId("b3:", bytes),
  };
}

/**
 * The production V0.1 artifact is assets-free. This fixture is the
 * deliberately assets-carrying subject for the anonymous asset arm.
 */
export async function anonymousPerimeterArtifact(
  tenantId: string,
  v = "anonymous-perimeter-v1",
): Promise<VersionArtifact> {
  const module = await normalizeSource(CARRIER_SOURCE, { catalogRecords: NO_CATALOG_RECORDS_V1 });

  return {
    v,
    tenantId,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "todo/create",
        handler: {
          kind: "module",
          module: "anonymous-perimeter.js",
          export: "create",
          id: "create",
        },
        envelope: signature("todo/create"),
        ...nativeModuleProjection(["args"]),
      },
      {
        path: "admin/rebuild",
        handler: {
          kind: "module",
          module: "anonymous-perimeter.js",
          export: "rebuild",
          id: "rebuild",
        },
        envelope: signature("admin/rebuild"),
        ...nativeModuleProjection(["args"]),
      },
    ],
    residue: [],
    serverModules: {
      "anonymous-perimeter.js": MODULE_SOURCE,
      "__karst/db-schema.js": "export {};\n",
    },
    serverPackages: [],
    serverTableEntities: {},
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new TextEncoder().encode(encodeToString(module)),
    assets: [
      asset("index.html", '<!doctype html><script src="/assets/app.js"></script>', "text/html"),
      asset(
        "assets/app.js",
        'document.body.dataset.app = "anonymous-perimeter";',
        "text/javascript",
      ),
    ],
  };
}
