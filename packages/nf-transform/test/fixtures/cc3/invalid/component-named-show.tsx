// Invalid: a user component definition named `Show` — `<Show>` always renders
// Solid's control, so a project binding of that name refuses KST_RESERVED_BINDING_NAME.
export function Show(props: { label: string }) {
  return <Text>{props.label}</Text>;
}
