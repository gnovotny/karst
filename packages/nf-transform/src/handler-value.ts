import { someRuntimeChild } from "@karst/nf-core";
import { Arrow } from "@karst/nf-core/nodes";
import type { ProtoNode } from "./proto";

/** A handler cannot hide JSX inside a return, container, call or nested callable. */
const containsJsx = (node: ProtoNode): boolean =>
  node.kind === "Element" || node.kind === "Fragment" || someRuntimeChild(node, containsJsx);

/** Values that are never a handler. Programs are not type-checked, so this stays a refusal. */
const NON_HANDLER_KINDS: ReadonlySet<string> = new Set([
  "StrLit",
  "NumLit",
  "BoolLit",
  "TemplateLit",
  "ObjectLit",
  "Element",
  "Fragment",
]);

const nonHandlerLabel = (kind: string): string =>
  kind === "Element"
    ? "a JSX element"
    : kind === "Fragment"
      ? "a JSX fragment"
      : `a ${kind} literal`;

/**
 * Source lowering and NF edits share the event-attribute value contract: any expression, evaluated
 * at the element, except a literal or JSX value that is never a handler (`onClick="save()"`,
 * `onClick={<b />}`, a value-less `onClick`); an inline arrow's body admits no JSX. Handler compatibility is the type verdict's.
 */
export function handlerValueRefusal(
  name: string,
  value: ProtoNode,
): {
  readonly code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" | "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED";
  readonly detail: string;
} | null {
  if (!/^on[A-Z]/u.test(name)) return null;
  if (NON_HANDLER_KINDS.has(value.kind)) {
    return {
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      detail: `event attribute ${name} holds ${nonHandlerLabel(value.kind)}, which is never a handler; pass a function, for example ${name}={() => save()}`,
    };
  }
  if (!Arrow.is(value) || !containsJsx(Arrow.body(value))) return null;
  return {
    code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED",
    detail:
      "bind-position arrow body is outside the handler body slice (JSX is not admitted); remove the JSX, or move the body into a named function and pass its name",
  };
}

/** The camelCase handler names of the installed Solid JSX typings, keyed by their lowercase event. */
const EVENT_HANDLER_NAMES: ReadonlyMap<string, string> = new Map(
  (
    "onAbort onAfterPrint onAnimationCancel onAnimationEnd onAnimationIteration onAnimationStart onAuxClick " +
    "onBeforeCopy onBeforeCut onBeforeInput onBeforeMatch onBeforePaste onBeforePrint onBeforeToggle onBeforeUnload " +
    "onBlur onCancel onCanPlay onCanPlayThrough onChange onClick onClose onCommand onCompositionEnd " +
    "onCompositionStart onCompositionUpdate onContextLost onContextMenu onContextRestored onCopy onCueChange onCut " +
    "onDblClick onDrag onDragEnd onDragEnter onDragExit onDragLeave onDragOver onDragStart onDrop onDurationChange " +
    "onEmptied onEncrypted onEnded onError onFocus onFocusIn onFocusOut onFormData onFullscreenChange " +
    "onFullscreenError onGotPointerCapture onHashchange onInput onInvalid onKeyDown onKeyPress onKeyUp " +
    "onLanguageChange onLoad onLoadedData onLoadedMetadata onLoadStart onLostPointerCapture onMessage " +
    "onMessageError onMouseDown onMouseEnter onMouseLeave onMouseMove onMouseOut onMouseOver onMouseUp onOffline " +
    "onOnline onOrientationChange onPageHide onPageShow onPaste onPause onPlay onPlaying onPointerCancel " +
    "onPointerDown onPointerEnter onPointerLeave onPointerMove onPointerOut onPointerOver onPointerUp onPopstate " +
    "onProgress onRateChange onReset onResize onScroll onScrollEnd onSeeked onSeeking onSelect onSelectionChange " +
    "onSelectStart onSlotChange onStalled onStorage onSubmit onSuspend onTimeUpdate onToggle onTouchCancel " +
    "onTouchEnd onTouchMove onTouchStart onTransitionCancel onTransitionEnd onTransitionRun onTransitionStart " +
    "onUnload onVolumeChange onWaiting onWheel"
  )
    .split(" ")
    .map((handler) => [handler.slice(2).toLowerCase(), handler]),
);

/**
 * Solid 2.0 treats lowercase `on*` names (`onclick`) and `on:` namespaced names as plain attributes:
 * a function value renders its source text instead of running on the event. Only the camelCase
 * `on[A-Z]` form is a handler. `isFunction` says the value is a function expression or arrow.
 */
export function inertEventAttributeRefusal(
  tag: string,
  name: string,
  isFunction: boolean,
): { readonly detail: string; readonly name: string; readonly replacement: string } | null {
  // The Solid compiler refuses the `on:` namespace on a native element whatever its value.
  const namespaced = name.startsWith("on:");
  if (!namespaced && (!isFunction || !/^on[a-z]/u.test(name))) return null;
  // Intrinsic elements only: a component prop named `onclick` is that component's own prop.
  if (!/^[a-z]/u.test(tag) || tag.includes(".")) return null;
  const event = name.startsWith("on:") ? name.slice(3) : name.slice(2);
  const replacement =
    EVENT_HANDLER_NAMES.get(event.toLowerCase()) ??
    `on${event.charAt(0).toUpperCase()}${event.slice(1)}`;
  return {
    name,
    replacement,
    detail:
      (namespaced
        ? `attribute ${name} on <${tag}> uses the on: namespace, which Solid 2.0 removed; `
        : `attribute ${name} on <${tag}> is a plain attribute in Solid 2.0, so a function value is ` +
          "rendered as text and never runs; ") + `rename it to ${replacement}`,
  };
}
