// `require('cluster')` inside Node's own `lib/net.js`, which asks whether a listening server is the
// primary. A Worker is always its own primary; the `cluster` builtin itself refuses to load.
export const isPrimary = true;

export default { isPrimary };
