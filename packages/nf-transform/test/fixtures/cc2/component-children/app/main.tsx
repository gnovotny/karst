// Wrapper that accepts children (Children flag; prop paths OK).
export function Panel(props: { title: string; children?: Children }) {
  return (
    <Stack>
      <Text>{props.title}</Text>
      {props.children}
    </Stack>
  );
}

const root = (
  <Panel title="box">
    <Text>inner</Text>
  </Panel>
);
