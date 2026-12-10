// Invalid: multiple returns in component body → KST_COMPONENT_DECLARATION_FORM_INVALID (body grammar).
export function BadCard(props: { label: string }) {
  return <Text>a</Text>;
  return <Text>b</Text>;
}
