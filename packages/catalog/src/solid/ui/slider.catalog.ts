import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Slider: {
      description: "Root for selecting one or more numeric values along a track.",
      guidance:
        "Compose optional labels with SliderTrack, SliderFill, and one SliderThumb per value.",
    },
    SliderFill: {
      description: "Filled portion of a slider track.",
      guidance: "Place inside SliderTrack.",
    },
    SliderLabel: {
      description: "Accessible label for a slider.",
      guidance: "Place inside Slider.",
    },
    SliderThumb: {
      description: "Focusable slider handle with its native input included.",
      guidance: "Place inside SliderTrack; render one thumb for each controlled value.",
    },
    SliderTrack: {
      description: "Track that positions slider fill and thumbs.",
      guidance: "Place inside Slider and nest SliderFill with SliderThumb parts.",
    },
    SliderValueLabel: {
      description: "Formatted current-value label for a slider.",
      guidance: "Place inside Slider; formatting is defined by the generated TypeScript API.",
    },
  },
  family: {
    id: "family/slider",
    title: "Slider",
    root: "Slider",
    members: [
      {
        exportName: "Slider",
      },
      {
        exportName: "SliderLabel",
        ancestors: ["Slider"],
      },
      {
        exportName: "SliderValueLabel",
        ancestors: ["Slider"],
      },
      {
        exportName: "SliderTrack",
        ancestors: ["Slider"],
      },
      {
        exportName: "SliderFill",
        ancestors: ["Slider", "SliderTrack"],
      },
      {
        exportName: "SliderThumb",
        ancestors: ["Slider", "SliderTrack"],
      },
    ],
    description: "Numeric range control with labels, a track and fill, and one or more thumbs.",
    guidance:
      "Slider owns values. SliderTrack contains SliderFill and SliderThumb parts; labels remain direct children of the root, usually SliderLabel and SliderValueLabel in one flex justify-between row above the track. Without a SliderLabel, name each SliderThumb with aria-label. The track is a thin pill and the thumb a solid dot; a disabled slider fades to half opacity.",
    section: "Controls and forms",
    directoryOrder: 12,
  },
  example: `import { Slider, SliderTrack, SliderFill, SliderThumb } from "karst/catalog";

export function SliderExample() {
  return (
    <Slider defaultValue={[50]}>
      <SliderTrack><SliderFill /><SliderThumb aria-label="Volume" /></SliderTrack>
    </Slider>
  );
}
`,
  probe: {
    selector: '[aria-label="Volume"]',
  },
});
