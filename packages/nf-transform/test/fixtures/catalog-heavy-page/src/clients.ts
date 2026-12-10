import { collection } from "karst/db";

/** @template-instance i:kf22c563d3c r:ca2021c4b381f76ab6d3b78ea5ddbc0a */
export const Clients = collection("clients", { name: { required: true, type: "text" }, email: { type: "text" } }, { title: "name" });
