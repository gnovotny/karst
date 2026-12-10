// Adapted from shadcn-ui/ui@97ddbf4274ed09d02aa7fd34375f2cf1e48cbbf0 apps/v4/registry/new-york-v4/ui/field.tsx.
import { createMemo, omit, Show } from "solid-js";
import type { ComponentProps } from "@solidjs/web";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/utils";

import { Label } from "./label";
import { Separator } from "./separator";

function FieldSet(props: ComponentProps<"fieldset">) {
  const others = omit(props, "class");
  return (
    <fieldset
      data-slot="field-set"
      class={cn(
        "flex flex-col gap-6",
        "has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3",
        props.class,
      )}
      {...others}
    />
  );
}

function FieldLegend(props: ComponentProps<"legend"> & { variant?: "legend" | "label" }) {
  const others = omit(props, "class", "variant");
  return (
    <legend
      data-slot="field-legend"
      data-variant={props.variant ?? "legend"}
      class={cn(
        "mb-3 font-medium",
        "data-[variant=legend]:text-base",
        "data-[variant=label]:text-sm",
        props.class,
      )}
      {...others}
    />
  );
}

function FieldGroup(props: ComponentProps<"div">) {
  const others = omit(props, "class");
  return (
    <div
      data-slot="field-group"
      class={cn(
        "group/field-group @container/field-group flex w-full flex-col gap-7 data-[slot=checkbox-group]:gap-3 [&>[data-slot=field-group]]:gap-4",
        props.class,
      )}
      {...others}
    />
  );
}

const fieldVariants = cva("group/field flex w-full", {
  variants: {
    orientation: {
      vertical: ["flex-col gap-1.5 [&>*]:w-full [&>.sr-only]:w-auto"],
      horizontal: [
        "flex-row items-center gap-3",
        "[&>[data-slot=field-label]]:flex-auto",
        "has-[>[data-slot=field-content]]:items-start has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      ],
      responsive: [
        "flex-col gap-1.5 @md/field-group:flex-row @md/field-group:gap-3 @md/field-group:items-center [&>*]:w-full @md/field-group:[&>*]:w-auto [&>.sr-only]:w-auto",
        "@md/field-group:[&>[data-slot=field-label]]:flex-auto",
        "@md/field-group:has-[>[data-slot=field-content]]:items-start @md/field-group:has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio]]:mt-px",
      ],
    },
  },
  defaultVariants: {
    orientation: "vertical",
  },
});

function Field(props: ComponentProps<"div"> & VariantProps<typeof fieldVariants>) {
  const others = omit(props, "class", "orientation");
  return (
    <div
      role="group"
      data-slot="field"
      data-orientation={props.orientation ?? "vertical"}
      class={cn(fieldVariants({ orientation: props.orientation ?? "vertical" }), props.class)}
      {...others}
    />
  );
}

function FieldContent(props: ComponentProps<"div">) {
  const others = omit(props, "class");
  return (
    <div
      data-slot="field-content"
      class={cn("group/field-content flex flex-1 flex-col gap-1.5 leading-snug", props.class)}
      {...others}
    />
  );
}

function FieldLabel(props: ComponentProps<typeof Label>) {
  const others = omit(props, "class");
  return (
    <Label
      data-slot="field-label"
      class={cn(
        "group/field-label peer/field-label flex w-fit gap-2 leading-snug group-data-[disabled=true]/field:opacity-50",
        "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col has-[>[data-slot=field]]:rounded-md has-[>[data-slot=field]]:border [&>*]:data-[slot=field]:p-4",
        "has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 dark:has-data-[state=checked]:bg-primary/10",
        props.class,
      )}
      {...others}
    />
  );
}

function FieldTitle(props: ComponentProps<"div">) {
  const others = omit(props, "class");
  return (
    <div
      data-slot="field-label"
      class={cn(
        "flex w-fit items-center gap-2 text-sm leading-snug font-medium group-data-[disabled=true]/field:opacity-50",
        props.class,
      )}
      {...others}
    />
  );
}

function FieldDescription(props: ComponentProps<"p">) {
  const others = omit(props, "class");
  return (
    <p
      data-slot="field-description"
      class={cn(
        "text-xs font-normal text-muted-foreground group-data-[orientation=horizontal]/field:text-balance",
        "last:mt-0 nth-last-2:-mt-1 [[data-variant=legend]+&]:-mt-1.5",
        "[&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
        props.class,
      )}
      {...others}
    />
  );
}

function FieldSeparator(
  props: ComponentProps<"div"> & {
    children?: ComponentProps<"div">["children"];
  },
) {
  const others = omit(props, "children", "class");
  return (
    <div
      data-slot="field-separator"
      data-content={String(!!props.children)}
      class={cn(
        "relative -my-2 h-5 text-sm group-data-[variant=outline]/field-group:-mb-2",
        props.class,
      )}
      {...others}
    >
      <Separator class="absolute inset-0 top-1/2" />
      {props.children && (
        <span
          class="relative mx-auto block w-fit bg-card px-2 text-muted-foreground"
          data-slot="field-separator-content"
        >
          {props.children}
        </span>
      )}
    </div>
  );
}

function FieldError(
  props: ComponentProps<"div"> & {
    errors?: Array<{ message?: string } | undefined>;
  },
) {
  const others = omit(props, "class", "children", "errors");
  const content = createMemo(() => {
    if (props.children) {
      return props.children;
    }

    if (!props.errors?.length) {
      return null;
    }

    const uniqueErrors = [
      ...new Map(props.errors.map((error) => [error?.message, error])).values(),
    ];

    if (uniqueErrors?.length == 1) {
      return uniqueErrors[0]?.message;
    }

    return (
      <ul class="ml-4 flex list-disc flex-col gap-1">
        {uniqueErrors.map((error) => error?.message && <li>{error.message}</li>)}
      </ul>
    );
  });

  return (
    <Show when={content()}>
      <div
        role="alert"
        data-slot="field-error"
        class={cn("text-xs font-normal text-destructive", props.class)}
        {...others}
      >
        {content()}
      </div>
    </Show>
  );
}

export {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldContent,
  FieldTitle,
};
