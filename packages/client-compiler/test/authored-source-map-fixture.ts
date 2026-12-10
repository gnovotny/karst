import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import { retainedClientLinkMaterializationV1 } from "../src/compile/emit-revision-core";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/** Exact noncanonical input: duplicate calls, a typed scope declaration and a length-changing import. */
export const AUTHORED_MAP_SOURCES = Object.freeze([
  {
    path: "src/Card.tsx",
    source:
      "// exact Card source\r\n\r\nexport function Card( props : { caption : string } ) {\r\n\tconst save = () => props.caption;\r\n\tsave(); save();\r\n\tthrow new Error( 'authored-map-planted-throw' );\r\n\treturn <article>{props.caption}</article>;\r\n}\r\n",
  },
  {
    path: "src/App.tsx",
    source:
      "import { Card as C } from './Card';\n\nexport const label : string = 'source-map';\n\nexport default function App( ) {\n\treturn <main><C caption={label}/></main>;\n}\n",
  },
]);

export async function authoredMapInput(
  sources: readonly { readonly path: string; readonly source: string }[] = AUTHORED_MAP_SOURCES,
  authoredSourceMaps = true,
) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return clientInputForRevision({
    routing: undefined,
    preferredModule: "src/App.tsx",
    project,
    authoredSourceMaps,
    projectId: "authored-map-baseline",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      project,
      Object.freeze({
        sessionId: "authored-map-baseline",
        walEpoch: "authored-map-baseline-v1",
        seq: 0,
        projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
  });
}

export async function emitAuthoredMapFixture(
  sources: readonly { readonly path: string; readonly source: string }[] = AUTHORED_MAP_SOURCES,
  authoredSourceMaps = true,
) {
  const input = await authoredMapInput(sources, authoredSourceMaps);
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const emitted = await emitRevision(
    input,
    Object.assign(async () => ecosystem, { library }),
  );
  const materialized = retainedClientLinkMaterializationV1(emitted.cold, {
    owners: emitted.linkOwners,
    authoredSourceMaps,
    sourceOrigins: input.sourceOrigins,
    generatedSourceSlots: input.generatedSourceSlots,
    projectId: input.projectId,
    entry: input.entry,
    libraryUrl: library.url,
  });
  if (materialized === undefined)
    throw new Error("cold emission lost its real delta materialization");
  return { input, emitted, materialized };
}
