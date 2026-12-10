import type { ValidComponent } from "@solidjs/web";
import { merge, omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as TextFieldPrimitive from "@kobalte/core/text-field";
import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";

type TextFieldRootProps<T extends ValidComponent = "div"> =
  TextFieldPrimitive.TextFieldRootProps<T> & {
    class?: string | undefined;
  };

const TextField = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TextFieldRootProps<T>>,
) => {
  const others = omit(props as TextFieldRootProps, "class");
  return <TextFieldPrimitive.Root class={cn("flex flex-col gap-1.5", props.class)} {...others} />;
};

type TextFieldInputProps<T extends ValidComponent = "input"> =
  TextFieldPrimitive.TextFieldInputProps<T> & {
    class?: string | undefined;
    type?:
      | "button"
      | "checkbox"
      | "color"
      | "date"
      | "datetime-local"
      | "email"
      | "file"
      | "hidden"
      | "image"
      | "month"
      | "number"
      | "password"
      | "radio"
      | "range"
      | "reset"
      | "search"
      | "submit"
      | "tel"
      | "text"
      | "time"
      | "url"
      | "week";
  };

const TextFieldInput = <T extends ValidComponent = "input">(
  rawProps: PolymorphicProps<T, TextFieldInputProps<T>>,
) => {
  const props = merge<TextFieldInputProps<T>[]>({ type: "text" }, rawProps);
  const others = omit(props as TextFieldInputProps, "type", "class");
  return (
    <TextFieldPrimitive.Input
      type={props.type}
      class={cn(
        "flex h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-42 data-[invalid]:border-destructive data-[invalid]:focus-visible:ring-1 data-[invalid]:focus-visible:ring-ring group-data-[invalid=true]/field:border-destructive group-data-[invalid=true]/field:focus-visible:border-destructive group-data-[invalid=true]/field:focus-visible:ring-1 group-data-[invalid=true]/field:focus-visible:ring-ring",
        props.class,
      )}
      {...others}
    />
  );
};

type TextFieldTextAreaProps<T extends ValidComponent = "textarea"> =
  TextFieldPrimitive.TextFieldTextAreaProps<T> & { class?: string | undefined };

const TextFieldTextArea = <T extends ValidComponent = "textarea">(
  props: PolymorphicProps<T, TextFieldTextAreaProps<T>>,
) => {
  const others = omit(props as TextFieldTextAreaProps, "class");
  return (
    <TextFieldPrimitive.TextArea
      class={cn(
        "flex min-h-19 w-full min-w-0 resize-y rounded-md border border-input bg-card px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-42 data-[invalid]:border-destructive data-[invalid]:focus-visible:ring-1 data-[invalid]:focus-visible:ring-ring group-data-[invalid=true]/field:border-destructive group-data-[invalid=true]/field:focus-visible:border-destructive group-data-[invalid=true]/field:focus-visible:ring-1 group-data-[invalid=true]/field:focus-visible:ring-ring",
        props.class,
      )}
      {...others}
    />
  );
};

const labelVariants = cva(
  "text-xs font-medium peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
  {
    variants: {
      variant: {
        label: "",
        description: "font-normal text-muted-foreground",
        error: "font-normal text-destructive",
      },
    },
    defaultVariants: {
      variant: "label",
    },
  },
);

type TextFieldLabelProps<T extends ValidComponent = "label"> =
  TextFieldPrimitive.TextFieldLabelProps<T> & { class?: string | undefined };

const TextFieldLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, TextFieldLabelProps<T>>,
) => {
  const others = omit(props as TextFieldLabelProps, "class");
  return <TextFieldPrimitive.Label class={cn(labelVariants(), props.class)} {...others} />;
};

type TextFieldDescriptionProps = TextFieldPrimitive.TextFieldDescriptionProps & {
  class?: string | undefined;
};

const TextFieldDescription = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TextFieldDescriptionProps>,
) => {
  const others = omit(props as TextFieldDescriptionProps, "class");
  return (
    <TextFieldPrimitive.Description
      class={cn(labelVariants({ variant: "description" }), props.class)}
      {...others}
    />
  );
};

type TextFieldErrorMessageProps<T extends ValidComponent = "div"> =
  TextFieldPrimitive.TextFieldErrorMessageProps<T> & {
    class?: string | undefined;
  };

const TextFieldErrorMessage = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TextFieldErrorMessageProps<T>>,
) => {
  const others = omit(props as TextFieldErrorMessageProps, "class");
  return (
    <TextFieldPrimitive.ErrorMessage
      class={cn(labelVariants({ variant: "error" }), props.class)}
      {...others}
    />
  );
};

export {
  TextField,
  TextFieldInput,
  TextFieldTextArea,
  TextFieldLabel,
  TextFieldDescription,
  TextFieldErrorMessage,
};
