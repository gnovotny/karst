// #136 ② — memo lift `invalid={!props.valid}` (annotated `props`).
// Genuine template-binder free-Ident escape remains refused.
export function Card(props: { valid: boolean; label: string }) {
  return <Text invalid={!props.valid}>{props.label}</Text>;
}

const root = <Card valid={true} label="x" />;
