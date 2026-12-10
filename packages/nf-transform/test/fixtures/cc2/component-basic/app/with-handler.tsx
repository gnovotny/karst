// Handler prop: caller's action bound through onSave → Button.onTap.
// Annotated prop-path read prints `props.onSave` (print.ts propReadText, annotated form).
export function SaveButton(props: { onSave: () => void }) {
  return <Button id="save" onTap={props.onSave}>Save</Button>;
}

function doSave() {}
const root = <SaveButton onSave={doSave} />;
