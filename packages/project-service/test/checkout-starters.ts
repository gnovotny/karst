import { fileURLToPath } from "node:url";

/** The checkout's starter directory, which tests read starters from. */
export const CHECKOUT_STARTERS = fileURLToPath(new URL("../../catalog/starters/", import.meta.url));

/**
 * Test-only starters, kept out of the checkout's starter directory, whose every entry is offered:
 * `asset-starter` declares one package, one `execution` setting and one PNG asset.
 */
export const STARTER_FIXTURES = fileURLToPath(
  new URL("../../catalog/test/fixtures/starters/", import.meta.url),
);
