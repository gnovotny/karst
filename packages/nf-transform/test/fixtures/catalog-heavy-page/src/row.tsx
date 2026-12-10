export function Row(props: { name: string }) {
  return <li class="row"><span>{props.name}</span><button type="button">Open</button></li>;
}
