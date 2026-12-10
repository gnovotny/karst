import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit, Show } from "solid-js";

import * as NumberFieldPrimitive from "@kobalte/core/number-field";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

const NumberField = NumberFieldPrimitive.Root;

const NumberFieldGroup: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div class={cn("relative rounded-md", props.class)} {...others} />;
};

type NumberFieldLabelProps<T extends ValidComponent = "label"> =
  NumberFieldPrimitive.NumberFieldLabelProps<T> & {
    class?: string | undefined;
  };

const NumberFieldLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, NumberFieldLabelProps<T>>,
) => {
  const others = omit(props as NumberFieldLabelProps, "class");
  return (
    <NumberFieldPrimitive.Label
      class={cn(
        "text-xs font-medium peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
        props.class,
      )}
      {...others}
    />
  );
};

type NumberFieldInputProps<T extends ValidComponent = "input"> =
  NumberFieldPrimitive.NumberFieldInputProps<T> & {
    class?: string | undefined;
  };

const NumberFieldInput = <T extends ValidComponent = "input">(
  props: PolymorphicProps<T, NumberFieldInputProps<T>>,
) => {
  const others = omit(props as NumberFieldInputProps, "class");
  return (
    <NumberFieldPrimitive.Input
      class={cn(
        "flex h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-42 data-[invalid]:border-destructive data-[invalid]:focus-visible:ring-1 data-[invalid]:focus-visible:ring-ring group-data-[invalid=true]/field:border-destructive group-data-[invalid=true]/field:focus-visible:border-destructive group-data-[invalid=true]/field:focus-visible:ring-1 group-data-[invalid=true]/field:focus-visible:ring-ring",
        props.class,
      )}
      {...others}
    />
  );
};

type NumberFieldIncrementTriggerProps<T extends ValidComponent = "button"> =
  NumberFieldPrimitive.NumberFieldIncrementTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const NumberFieldIncrementTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, NumberFieldIncrementTriggerProps<T>>,
) => {
  const others = omit(props as NumberFieldIncrementTriggerProps, "class", "children");
  return (
    <NumberFieldPrimitive.IncrementTrigger
      class={cn(
        "absolute right-1 top-0 inline-flex h-1/2 w-4 items-center justify-center",
        props.class,
      )}
      {...others}
    >
      <Show
        when={props.children}
        fallback={
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-4"
          >
            <path d="M6 15l6 -6l6 6" />
          </svg>
        }
      >
        {(children) => children()}
      </Show>
    </NumberFieldPrimitive.IncrementTrigger>
  );
};

type NumberFieldDecrementTriggerProps<T extends ValidComponent = "button"> =
  NumberFieldPrimitive.NumberFieldDecrementTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const NumberFieldDecrementTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, NumberFieldDecrementTriggerProps<T>>,
) => {
  const others = omit(props as NumberFieldDecrementTriggerProps, "class", "children");
  return (
    <NumberFieldPrimitive.DecrementTrigger
      class={cn(
        "absolute bottom-0 right-1 inline-flex h-1/2 w-4 items-center justify-center",
        props.class,
      )}
      {...others}
    >
      <Show
        when={props.children}
        fallback={
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-4"
          >
            <path d="M6 9l6 6l6 -6" />
          </svg>
        }
      >
        {(children) => children()}
      </Show>
    </NumberFieldPrimitive.DecrementTrigger>
  );
};

type NumberFieldDescriptionProps = NumberFieldPrimitive.NumberFieldDescriptionProps & {
  class?: string | undefined;
};

const NumberFieldDescription = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, NumberFieldDescriptionProps>,
) => {
  const others = omit(props as NumberFieldDescriptionProps, "class");
  return (
    <NumberFieldPrimitive.Description
      class={cn("text-xs text-muted-foreground", props.class)}
      {...others}
    />
  );
};

type NumberFieldErrorMessageProps<T extends ValidComponent = "div"> =
  NumberFieldPrimitive.NumberFieldErrorMessageProps<T> & {
    class?: string | undefined;
  };

const NumberFieldErrorMessage = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, NumberFieldErrorMessageProps<T>>,
) => {
  const others = omit(props as NumberFieldErrorMessageProps, "class");
  return (
    <NumberFieldPrimitive.ErrorMessage
      class={cn("text-xs text-destructive", props.class)}
      {...others}
    />
  );
};

export {
  NumberField,
  NumberFieldGroup,
  NumberFieldLabel,
  NumberFieldInput,
  NumberFieldIncrementTrigger,
  NumberFieldDecrementTrigger,
  NumberFieldDescription,
  NumberFieldErrorMessage,
};
