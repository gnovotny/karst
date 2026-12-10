import { createSignal } from "solid-js";
import { collection } from "karst/db";
// Recursion archetype (doc 22 §5): a component whose body <For>s over child
// items and instantiates itself. `each={props.item.children}` is a $prop path
// read in a platform read slot. Depth unfolds against data.
export const TreeItem = collection("treeItem", {
  label: { type: "text" },
});

export function TreeNode(props: { item: TreeItem }) {
  const [open, setOpen] = createSignal(true);
  function collapse() {
    setOpen(false);
  }
  return (
    <Stack>
      <Text onTap={collapse}>{props.item.label}</Text>
      <Show when={open()}>
        <For each={props.item.children} keyed={(child) => child.label}>
          {(child) => <TreeNode item={child} />}
        </For>
      </Show>
    </Stack>
  );
}

const root = <TreeNode item={TreeItem} />;
