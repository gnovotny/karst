import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
/** Shared daemon test style and client-ecosystem fixtures. */
import type { EmittedModule } from "@karst/client-compiler";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { ecosystemLibraryIdsHeader } from "@karst/atlas";
import { frozenClientLibraryFixture } from "../../client-compiler/test/frozen-client-library-fixture";

let clientEcosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

/** Exact-library daemon fixture whose ecosystem identity follows the requested roster. */
export function clientEcosystemBuilderFixture(): Promise<EcosystemBundleBuilder> {
  clientEcosystemBuilder ??= frozenClientLibraryFixture().then((library) =>
    Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]): Promise<EmittedModule> => {
        if (options.libraryUrl !== library.url || options.libraryHash !== library.hash) {
          throw new TypeError(
            "daemon ecosystem fixture received mismatched client-library authority",
          );
        }
        const specifiers = [...options.specifiers].sort();
        const marker = JSON.stringify({ libraryHash: options.libraryHash, specifiers });
        // A served bundle opens with the identity of each library it installs.
        const ids = Object.fromEntries(
          specifiers.map((specifier) => [
            specifier,
            hashCanonicalId(
              "b3:",
              new TextEncoder().encode(
                JSON.stringify({ libraryHash: options.libraryHash, specifier }),
              ),
            ),
          ]),
        );
        const bytes = new TextEncoder().encode(
          `${ecosystemLibraryIdsHeader(ids)}export default ${marker};\n`,
        );
        const hash = hashCanonicalId("b3:", bytes);
        return Object.freeze({
          bytes,
          hash,
          url: `/m/${hash.replace(":", "-")}.js`,
          map: new Uint8Array(),
        });
      },
      { library },
    ),
  );
  return clientEcosystemBuilder;
}

/**
 * The accepted style head every daemon test session needs, because after the cutover a session
 * cannot be constructed without one — a format-4 checkpoint carries a stylesheet and a style
 * authority, and neither may be defaulted inside the daemon (that would be ambient authority).
 *
 * A FIXTURE, not a production value: the ids here are fixed test bytes, and the only real producer
 * of a `stylesheetId` is the style engine. Tests that care about real stylesheet identity build
 * their own head; everything else just needs a session to exist, and uses this.
 */
const TEST_STYLE_HEAD_VALUE = {
  stylesheet: Object.freeze({
    path: "style.css" as const,
    stylesheetId: `b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    acceptedSource: '@import "tailwindcss";\n',
    imports: Object.freeze([]),
  }),
  authority: Object.freeze({
    engineSchemaVersion: "style-engine-v1",
    styleEngineAuthorityId: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    tailwindVersion: "4.3.2" as const,
    tailwindIntegrity: "sha512-daemon-test-fixture",
    catalogStyleAuthorityId: `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    safetyPolicyVersion: "style-safety-v1",
  }),
};

/** One complete selected-v4 style head for session tests. */
export const TEST_STYLE_HEAD = Object.freeze(TEST_STYLE_HEAD_VALUE);
