import type { JSX } from "@solidjs/web";
import TriangleAlertIcon from "@lucide/solid/icons/triangle-exclamation-point";

import { Alert, AlertDescription } from "../ui/alert";

/**
 * Internal: a failed action's message under a form or in its confirm dialog: a danger Alert with a
 * warning mark. The Alert announces it (`role="alert"`).
 */
const ActionFailure = (props: { readonly message: string }): JSX.Element => (
  <Alert variant="destructive">
    <TriangleAlertIcon class="size-4" />
    <AlertDescription style={{ "overflow-wrap": "anywhere" }}>{props.message}</AlertDescription>
  </Alert>
);

export { ActionFailure };
