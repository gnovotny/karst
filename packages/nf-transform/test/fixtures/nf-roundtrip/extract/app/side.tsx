export function Side() {
  return (
    <aside>
      <hr />
    </aside>
  );
}

export function Shell(props: { children?: unknown }) {
  return <main class="shell">{props.children}</main>;
}
