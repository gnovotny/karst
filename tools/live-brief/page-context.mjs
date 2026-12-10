/**
 * The page a person would have open during a turn: a browser context on the project's page whose
 * Helm panel is subscribed to the trial's conversation, so the service records that page's reports.
 * The turn's message is sent as this page's: the service runs the turn's `app_observe` and `app_act`
 * calls in the document that sent its message (`packages/project-service/src/app-requests.ts`), and
 * a message from no page answers them `app-detached`. Audits never use it: they read in fresh
 * contexts of their own.
 */

/**
 * Helm's selected conversation (`packages/helm/src/panel/storage.ts`). The panel reads it from
 * `sessionStorage` as the bare conversation id (`selection.ts`), so an init script writes it before
 * the page's scripts run.
 */
export const SELECTED_SESSION_KEY = "karst.helm.selected-session.v1";

/**
 * The page's Helm panel with its conversation stream open. That stream runs inside the document's
 * carrier, which names the tab (`karst.tab-id.v1`), so a message sent after it carries the tab: a
 * document that replaces this one in the tab (a reload) takes an open app request over.
 */
export const HELM_LINKED = '[data-helm-panel][data-link="open"]';
/** The document's gateway client id, which Helm sends as `x-karst-project-client`. */
export const CLIENT_ATTRIBUTE = "data-project-client";
const LINK_TIMEOUT_MS = 120_000;

/**
 * Open the page and wait for its Helm link. The result's `clientId` is the document's, for the
 * turn's message; `close()` ends the context. `browser` is a Playwright browser. `cookies`, each
 * `{name, value}`, is the admin session of a project with accounts on: with auth enabled only an
 * author's or admin's document carries Helm.
 */
export async function openHelmPage(
  browser,
  { baseUrl, conversationId, cookies, linkTimeoutMs = LINK_TIMEOUT_MS },
) {
  const context = await browser.newContext();
  let clientId;
  try {
    if (cookies !== undefined) {
      await context.addCookies(cookies.map(({ name, value }) => ({ name, value, url: baseUrl })));
    }
    await context.addInitScript(
      ([key, id]) => {
        try {
          globalThis.sessionStorage.setItem(key, id);
        } catch {
          // Storage blocked: the panel opens unselected and no page subscribes to the conversation.
        }
      },
      [SELECTED_SESSION_KEY, conversationId],
    );
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: "load" });
    await page.waitForSelector(HELM_LINKED, { state: "attached", timeout: linkTimeoutMs });
    clientId = await page.evaluate(
      (name) => globalThis.document.documentElement.getAttribute(name),
      CLIENT_ATTRIBUTE,
    );
    if (typeof clientId !== "string" || clientId === "") {
      throw new Error(`the page carries no ${CLIENT_ATTRIBUTE}`);
    }
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
  return { clientId, close: () => context.close() };
}
