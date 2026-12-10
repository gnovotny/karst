/**
 * The inline looks of the fallbacks Karst renders inside an app's page (a component that could not
 * render, a read that could not load, a stopped program): the app's theme tokens (`@karst/catalog`
 * `theme.css`), each with a fallback for an app without them, so a fallback matches the app's theme
 * and still reads plainly without one. Inline, since no stylesheet of Karst's is in the app's page.
 */
const BORDER = "var(--color-border,rgba(127,127,127,0.35))";
const RADIUS = "var(--radius,0.5rem)";
const FONT = "font-family:var(--font-sans,system-ui,sans-serif);font-size:0.875rem;line-height:1.4";

/** A fallback inside a line or a layout: a small dashed box, muted text. */
export const FALLBACK_INLINE_STYLE = `display:inline-flex;align-items:center;flex-wrap:wrap;gap:0.5rem;padding:0.375rem 0.625rem;border:1px dashed ${BORDER};border-radius:${RADIUS};color:var(--color-muted-foreground,inherit);${FONT}`;

/** A fallback that holds a block of the page: a card with its lines stacked. */
export const FALLBACK_BLOCK_STYLE = `display:flex;flex-direction:column;align-items:flex-start;gap:0.5rem;padding:0.75rem 1rem;border:1px solid ${BORDER};border-radius:${RADIUS};background:var(--color-card,transparent);color:var(--color-card-foreground,inherit);white-space:pre-wrap;${FONT}`;

/** A secondary line in a fallback. */
export const FALLBACK_NOTE_STYLE = "margin:0;color:var(--color-muted-foreground,inherit)";

/** A fallback's button: outlined, the app's foreground. */
export const FALLBACK_BUTTON_STYLE = `display:inline-flex;align-items:center;height:1.75rem;padding:0 0.625rem;border:1px solid ${BORDER};border-radius:calc(${RADIUS} - 2px);background:var(--color-background,transparent);color:var(--color-foreground,inherit);font:inherit;font-weight:500;cursor:pointer`;
