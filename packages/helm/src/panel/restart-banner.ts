/**
 * The Settings tab's one Restart banner: what waits for a
 * restart, gathered from the sections that know it. The banner offers Restart where the tab has
 * project actions.
 *
 * - `configuration`: how many configuration rows wait for a restart (`restartPendingCount`).
 * - `secrets`: the last secrets save's need, `null` when none waits. `restart-required` waits until
 *   a restart, even one the section starts by itself, since that restart can be busy, cancelled or
 *   refused; `failed` is a save the running app could not apply, which a restart applies.
 */
export interface RestartNeeds {
  readonly configuration: number;
  readonly secrets: "restart-required" | "failed" | null;
}

export const NO_RESTART_NEEDS: RestartNeeds = Object.freeze({ configuration: 0, secrets: null });

/** The banner's text for `needs`, or `null` when nothing waits. */
export function restartBanner(needs: RestartNeeds): string | null {
  const parts: string[] = [];
  if (needs.configuration === 1) parts.push("1 configuration setting");
  else if (needs.configuration > 1)
    parts.push(`${String(needs.configuration)} configuration settings`);
  if (needs.secrets === "restart-required") parts.push("a secrets change");
  else if (needs.secrets === "failed")
    parts.push("a secrets change the running app could not apply");
  if (parts.length === 0) return null;
  const subject = parts.join(" and ");
  const plural = parts.length > 1 || needs.configuration > 1;
  return `${subject.charAt(0).toUpperCase()}${subject.slice(1)} ${plural ? "wait" : "waits"} for a restart.`;
}
