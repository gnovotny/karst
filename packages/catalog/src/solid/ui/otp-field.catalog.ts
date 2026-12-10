import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    OTPField: {
      description: "Root for a segmented one-time-code input.",
      guidance:
        "Place the hidden input and one or more slot groups beneath this root; the root owns the code value and active-slot state.",
    },
    OTPFieldGroup: {
      description: "Layout group for one-time-code slots, spaced as separate cells.",
      guidance: "Place inside OTPField and populate it with OTPFieldSlot children.",
    },
    OTPFieldInput: {
      description: "Underlying input that captures one-time-code keyboard entry.",
      guidance:
        "Place inside OTPField; visible characters are projected through OTPFieldSlot parts.",
    },
    OTPFieldSeparator: {
      description: "Visual separator between groups of one-time-code slots.",
      guidance: "Place between OTPFieldGroup siblings inside OTPField; it renders a dot marker.",
    },
    OTPFieldSlot: {
      description: "Visible character slot for one position in a one-time code.",
      guidance:
        "Place inside OTPFieldGroup and assign its zero-based position; it reads value and caret state from OTPField context.",
    },
  },
  family: {
    id: "family/otp-field",
    title: "OTP Field",
    root: "OTPField",
    members: [
      {
        exportName: "OTPField",
      },
      {
        exportName: "OTPFieldInput",
        ancestors: ["OTPField"],
      },
      {
        exportName: "OTPFieldGroup",
        ancestors: ["OTPField"],
      },
      {
        exportName: "OTPFieldSlot",
        ancestors: ["OTPField", "OTPFieldGroup"],
      },
      {
        exportName: "OTPFieldSeparator",
        ancestors: ["OTPField"],
      },
    ],
    description:
      "Segmented one-time-code input with capture input, visual slot groups, and separators.",
    guidance:
      "OTPField owns value and active-slot state. OTPFieldInput captures entry; groups contain indexed slots, with separators between groups.",
    section: "Controls and forms",
    directoryOrder: 15,
  },
  example: `import { OTPField, OTPFieldInput, OTPFieldGroup, OTPFieldSlot } from "karst/catalog";

export function OTPFieldExample() {
  return (
    <OTPField maxLength={3}>
      <OTPFieldInput aria-label="Verification code" />
      <OTPFieldGroup><OTPFieldSlot index={0} /><OTPFieldSlot index={1} /><OTPFieldSlot index={2} /></OTPFieldGroup>
    </OTPField>
  );
}
`,
  probe: {
    selector: '[aria-label="Verification code"]',
  },
});
