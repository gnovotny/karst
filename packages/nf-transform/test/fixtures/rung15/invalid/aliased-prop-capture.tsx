// #136 ② — aliased destructured prop `{ valid: ok }` free-Ident capture.
// Alias→prop mapping is part of the canonical capture env.
export function Card({ valid: ok, label }: { valid: boolean; label: string }) {
  return (
    <Text invalid={!ok} onTap={() => { const _ = ok; }}>
      {label}
    </Text>
  );
}

const root = <Card valid={true} label="x" />;
