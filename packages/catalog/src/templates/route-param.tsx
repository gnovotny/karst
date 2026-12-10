import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { useParams } from "@solidjs/router";
import { Callout, CalloutContent } from "karst/catalog";
import { hole } from "karst/templates";

/**
 * Reads one URL parameter of the route that renders this component, such as id in
 * /projects/:id/tasks. Children bind id; RecordDetail and RelatedRecordList bind it as their id. A
 * nested RouteParam or a RecordDetail section shadows an outer id. Without the parameter (or
 * outside a Router) it shows a KST_ROUTE_PARAM_MISSING alert instead of its children.
 */
export function RouteParam() {
  const name = hole<string>("name", {
    from: "route-params",
    doc: "The parameter name, one that every route rendering this component has, such as id for /projects/:id.",
  });
  // useParams throws outside a Router; that reads as a missing parameter.
  const params = (() => {
    try {
      return useParams();
    } catch {
      return undefined;
    }
  })();
  const id: () => string | undefined = () => params?.[name];
  return (
    <Show
      when={id() !== undefined}
      fallback={
        <Callout variant="error" role="alert">
          <CalloutContent>{`KST_ROUTE_PARAM_MISSING: This URL has no ${name} parameter. Rename the parameter or place this under a route that has it.`}</CalloutContent>
        </Callout>
      }
    >
      {hole<JSX.Element[]>("content", {
        doc: "Children reading the parameter through the id binding, such as RecordDetail with id bound to id.",
      })}
    </Show>
  );
}
