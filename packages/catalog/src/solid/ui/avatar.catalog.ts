import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Avatar: {
      description: "Root for an image avatar with a loading fallback.",
      guidance:
        "Compose AvatarImage and AvatarFallback inside this root. A round 46 px frame with a thin border; set size-* on the root to resize it, such as size-8 in a list row.",
    },
    AvatarFallback: {
      description: "Fallback content shown while an avatar image is unavailable.",
      guidance:
        "Place inside Avatar alongside AvatarImage. Give it the person's two initials; they show in small semibold muted text.",
    },
    AvatarImage: {
      description: "Image part of an avatar.",
      guidance: "Place inside Avatar; AvatarFallback handles the unavailable-image state.",
    },
  },
  family: {
    id: "family/avatar",
    title: "Avatar",
    root: "Avatar",
    members: [
      {
        exportName: "Avatar",
      },
      {
        exportName: "AvatarImage",
        ancestors: ["Avatar"],
      },
      {
        exportName: "AvatarFallback",
        ancestors: ["Avatar"],
      },
    ],
    description: "Image avatar composed from a root, image, and fallback.",
    guidance:
      "Place AvatarImage and AvatarFallback inside Avatar; the image primitive chooses the visible state.",
    section: "Data display",
    directoryOrder: 3,
  },
  example: `import { Avatar, AvatarFallback } from "karst/catalog";

export function AvatarExample() {
  return (
    <Avatar><AvatarFallback>AB</AvatarFallback></Avatar>
  );
}
`,
  probe: {
    text: "AB",
  },
});
