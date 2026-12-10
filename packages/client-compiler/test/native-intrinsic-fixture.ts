/**
 * One authored source image shared by the canonical, emitted-browser, Session, and installed
 * project proofs. Keep this fixture valid against the installed @solidjs/web JSX declarations.
 */
export const NATIVE_INTRINSIC_SOURCE = `import { createMemo, createSignal } from "solid-js";

export function App(props: { label?: string }) {
  const [disabled, setDisabled] = createSignal(false);
  const [stringState, setStringState] = createSignal(false);
  const [removeStrings, setRemoveStrings] = createSignal(false);
  const [selectionStart, setSelectionStart] = createSignal(1);
  const [events, setEvents] = createSignal("none");
  const memoDisabled = createMemo(() => disabled());
  const stateText = createMemo(() => removeStrings() ? undefined : stringState() ? "true" : "false");
  const namedTitle = "named-value";
  let variableRef: HTMLButtonElement | undefined;
  let callbackRefRan = false;

  function helperDisabled() {
    return disabled();
  }

  function namedClick(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const atNativeTime = variableRef === event.currentTarget && callbackRefRan;
    setEvents(\`named:\${event.type}:\${event.currentTarget.tagName}:\${event.button}:\${event.detail}:\${event.isTrusted}:\${atNativeTime}\`);
  }

  return <main id="native-root" title={props.label ?? "prop-default"}>
    <div id="literal-title" title="literal-value" />
    <div id="named-title" title={namedTitle} />
    <button id="literal-false" disabled={false}>literal false</button>
    <button id="literal-true" disabled={true}>literal true</button>
    <button id="signal-disabled" disabled={disabled()}>signal</button>
    <button id="memo-disabled" disabled={memoDisabled()}>memo</button>
    <button id="helper-disabled" disabled={helperDisabled()}>helper</button>
    <button id="variable-ref" ref={variableRef} onClick={namedClick}>named event</button>
    <button id="callback-ref" ref={(element) => {
      callbackRefRan = true;
      element.dataset.refTag = element.tagName;
      element.dataset.refActual = String(element.tagName === "BUTTON");
      element.dataset.refConnected = String(element.isConnected);
    }}>callback ref</button>
    <button id="inline-event" onClick={(event) => {
      const atNativeTime = event.currentTarget.tagName === "BUTTON" && callbackRefRan;
      setEvents(\`inline:\${event.type}:\${event.currentTarget.tagName}:\${event.button}:\${event.detail}:\${event.isTrusted}:\${atNativeTime}\`);
    }}>inline event</button>
    <button id="toggle-disabled" onClick={() => {
      setDisabled((value) => !value);
      setSelectionStart((value) => value === 1 ? 2 : 1);
    }}>toggle booleans</button>
    <button id="update-strings" onClick={() => setStringState(true)}>update strings</button>
    <button id="remove-strings" onClick={() => setRemoveStrings(true)}>remove strings</button>
    <div id="string-values" data-state={stateText()} aria-hidden={stateText()}>{stateText() ?? "removed"}</div>
    <textarea id="property-value" value="abcd" prop:selectionStart={selectionStart()} />
    <output id="event-log">{events()}</output>
    <svg id="svg-root" viewBox="0 0 10 10">
      <foreignObject id="foreign-object" x="1" y="1" width="8" height="8">
        <div id="foreign-html">html child</div>
      </foreignObject>
    </svg>
  </main>;
}
`;
