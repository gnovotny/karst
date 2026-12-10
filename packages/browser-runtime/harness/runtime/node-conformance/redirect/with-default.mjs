// Served to node-worker's ES-module redirect: a default export beside a named one.
import { read } from "./counter.mjs";
export default "default-value";
export const named = "named-value";
export const readCounter = read;
