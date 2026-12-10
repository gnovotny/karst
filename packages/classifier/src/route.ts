// Route resolution. Chat uses the route the
// conversation's application fixed (`policy.routeLocked`), else the session's override, else the
// project route; generation runs always use the project route. An unset project route is `agent`.
// A chosen classifier route without the classifier provider's credential refuses on every target
// and every conversation.
import type { SourceTargetV1 } from "@karst/authoring-surface/source-target-contract";
import type { Route, RouteSettings } from "./route-settings.js";
import type { ClassifierActiveRoute, ClassifierTurnMode } from "./turn.js";

export type ClassifierRouteDecision =
  /** Route `agent`: the prompt goes to Pi unchanged. */
  | { readonly kind: "pi"; readonly route: Route }
  | {
      readonly kind: "classifier";
      readonly route: ClassifierActiveRoute;
      readonly target: SourceTargetV1;
    }
  /** `missing-key`: KST_CLASSIFIER_UNAVAILABLE. */
  | {
      readonly kind: "refused";
      readonly route: ClassifierActiveRoute;
      readonly reason: "missing-key";
    };

/** The route a request of `mode` runs on; null is the unset project route (its default applies). */
export function effectiveClassifierRoute(
  settings: RouteSettings,
  mode: ClassifierTurnMode,
  sessionId: string | undefined,
  routeLocked?: Route,
): Route | null {
  if (mode !== "chat") return settings.route;
  if (routeLocked !== undefined) return routeLocked;
  if (sessionId !== undefined && Object.hasOwn(settings.sessionRoutes, sessionId))
    return settings.sessionRoutes[sessionId]!;
  return settings.route;
}

export async function resolveClassifierRoute(input: {
  readonly settings: RouteSettings;
  readonly hasKey: () => Promise<boolean>;
  readonly mode: ClassifierTurnMode;
  readonly sessionId: string | undefined;
  /** The conversation's bound program: its classifier target. */
  readonly programId: string | undefined;
  /** The route the conversation's application fixed; it decides chat requests. */
  readonly routeLocked?: Route;
}): Promise<ClassifierRouteDecision> {
  const chosen = effectiveClassifierRoute(
    input.settings,
    input.mode,
    input.sessionId,
    input.routeLocked,
  );
  if (chosen === null || chosen === "agent") return { kind: "pi", route: "agent" };
  const route = chosen;
  if (!(await input.hasKey())) return { kind: "refused", route, reason: "missing-key" };
  return {
    kind: "classifier",
    route,
    target:
      input.programId === undefined
        ? { kind: "project" }
        : { kind: "program", programId: input.programId },
  };
}
