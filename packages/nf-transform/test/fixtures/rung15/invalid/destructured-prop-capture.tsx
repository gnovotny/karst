// #136 ② — bind-arrow free-Ident of a destructured prop admits
// (ComponentParams join bodyBound).
export function Card({ valid, label }: { valid: boolean; label: string }) {
  return <Text onTap={() => { const _ = valid; }}>{label}</Text>;
}

const root = <Card valid={true} label="x" />;
