import { collection } from "karst/db";

/** @template-instance i:k8c15a04c92 r:a02ff8f6eea9c82049572c98cee5862e */
export const Tasks = collection("tasks", { title: { required: true, type: "text" }, notes: { type: "text" } }, { title: "title" });
