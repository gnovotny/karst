// Nested component-in-component chain (two-link Outer → Inner).
export function Inner(props: { label: string }) {
  return <Text>{props.label}</Text>;
}

export function Outer(props: { label: string }) {
  return <Inner label={props.label} />;
}

const root = <Outer label="nest" />;
