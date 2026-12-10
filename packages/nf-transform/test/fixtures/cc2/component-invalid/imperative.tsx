// Ordinary compiled-client control flow: mutable local plus expression statement.
export function BadCard(props: { label: string }) {
  let n = 0;
  n = n + 1;
  return <Text>x</Text>;
}
