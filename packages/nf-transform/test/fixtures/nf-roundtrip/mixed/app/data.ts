import { collection } from "karst/db";

/** @area crm */
export const People = collection("people", { name: { required: true, type: "text" }, age: { type: "number" } }, { title: "name" });
