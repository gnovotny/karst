/**
 * Private nested-worker bundle entry. Release/deploy assembly emits this file
 * beside the owning host executable; ModuleExecutor bundles it into each
 * materialized worker runtime through a private virtual specifier.
 */
export { prepareInsertRow, validate, writeValueRepair } from "@karst/db/shape";
// Server modules build retained Router queries with the transport key rule (`__karst/runtime.js`).
export { createTransportQuery } from "@karst/server-operation";
