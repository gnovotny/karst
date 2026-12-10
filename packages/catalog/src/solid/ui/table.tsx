// An 11 px frame with a half-pixel ring, a raised header row of 14 px medium muted text, 6/8 px by
// 13 px cells divided by 1 px lines, top-aligned. The frame scrolls sideways when the columns are
// wider than it. A body row takes a menu row's highlight on hover and when selected (DataTable's
// selection). A frame whose table overflows it becomes a labelled region in the tab order, so a
// keyboard can scroll it.
import type { Component } from "solid-js";
import { createSignal, omit, onSettled } from "solid-js";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

const Table: Component<LayoutProps<"table">> = (props) => {
  const others = omit(props, "class");
  let frame: HTMLDivElement | undefined;
  // The scroll region's name (the caption, else "Table") while the table overflows the frame.
  const [region, setRegion] = createSignal<string>();
  onSettled(() => {
    const el = frame;
    if (el === undefined || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      const overflows = el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight;
      setRegion(
        overflows ? el.querySelector("caption")?.textContent?.trim() || "Table" : undefined,
      );
    });
    observer.observe(el);
    if (el.firstElementChild !== null) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  });
  return (
    <div
      ref={frame}
      role={region() === undefined ? undefined : "region"}
      aria-label={region()}
      tabindex={region() === undefined ? undefined : 0}
      class="relative w-full overflow-auto rounded-[calc(var(--radius)+3px)] ring-[0.5px] ring-foreground/12 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <table class={cn("w-full caption-bottom text-sm", props.class)} {...others} />
    </div>
  );
};

const TableHeader: Component<LayoutProps<"thead">> = (props) => {
  const others = omit(props, "class");
  return (
    <thead
      class={cn("bg-popover [&_tr]:border-b [&_tr]:hover:bg-transparent", props.class)}
      {...others}
    />
  );
};

const TableBody: Component<LayoutProps<"tbody">> = (props) => {
  const others = omit(props, "class");
  return <tbody class={cn("bg-background [&_tr:last-child]:border-0", props.class)} {...others} />;
};

const TableFooter: Component<LayoutProps<"tfoot">> = (props) => {
  const others = omit(props, "class");
  return (
    <tfoot
      class={cn(
        "border-t bg-popover font-medium [&_tr:last-child]:border-0 [&_tr]:hover:bg-transparent",
        props.class,
      )}
      {...others}
    />
  );
};

const TableRow: Component<LayoutProps<"tr">> = (props) => {
  const others = omit(props, "class");
  return (
    <tr
      class={cn("border-b hover:bg-accent data-[state=selected]:bg-accent", props.class)}
      {...others}
    />
  );
};

const TableHead: Component<LayoutProps<"th">> = (props) => {
  const others = omit(props, "class");
  return (
    <th
      class={cn(
        "px-[13px] py-[6px] text-start align-top font-medium text-muted-foreground [&:has([role=checkbox])]:pr-0 [&:not(:last-child)]:border-e",
        props.class,
      )}
      {...others}
    />
  );
};

const TableCell: Component<LayoutProps<"td">> = (props) => {
  const others = omit(props, "class");
  return (
    <td
      class={cn(
        "px-[13px] py-[8px] align-top [&:has([role=checkbox])]:pr-0 [&:not(:last-child)]:border-e",
        props.class,
      )}
      {...others}
    />
  );
};

const TableCaption: Component<LayoutProps<"caption">> = (props) => {
  const others = omit(props, "class");
  return <caption class={cn("py-[9px] text-xs text-muted-foreground", props.class)} {...others} />;
};

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
