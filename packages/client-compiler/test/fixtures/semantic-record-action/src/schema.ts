// @ts-ignore -- `karst/db` is resolved by the installed project, not the test-owner package.
import { collection } from "karst/db";

export const Project = collection("project", {
  name: { type: "text", required: true },
  ownerId: { type: "text", required: true },
  workspaceId: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
});

export type ProjectRow = {
  id: string;
  name: string;
  ownerId: string;
  workspaceId: string;
  status: "active" | "archived";
};

export type ProjectActionInput = { projectId: string };

/** Fixture-owned meaning: equal string types alone cannot choose the ID. */
export const projectActionInputContract = {
  row: "ProjectRow",
  input: "ProjectActionInput",
  fields: { projectId: "id" },
} as const;
