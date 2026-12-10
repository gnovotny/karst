// Invalid: lowercase-named JSX-returning function (not a ComponentDecl).
export function badCard(props: { label: string }) {
  return <Text>x</Text>;
}
