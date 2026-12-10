// Invalid: props type outside contract subset (union of non-literals) → refused.
export function BadCard(props: { label: string | number }) {
  return <Text>x</Text>;
}
