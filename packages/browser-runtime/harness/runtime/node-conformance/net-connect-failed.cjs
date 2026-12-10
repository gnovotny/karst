// A connect that fails reports `error` then `close`, and the socket stops holding the process: the
// script ends on its own, with nothing left to run. Node fails the name lookup (`.invalid` never
// resolves, RFC 6761); browser-node sends the connect to the guest relay, which the conformance
// page does not configure, so the relay connect fails.
const net = require("net");

const socket = net.connect(80, "karst-conformance.invalid");
socket.on("connect", () => process.stdout.write("connect\n"));
socket.on("error", (error) => process.stdout.write(`error ${error instanceof Error}\n`));
socket.on("close", (hadError) => process.stdout.write(`close ${hadError}\n`));
process.on("exit", (code) => process.stdout.write(`exit ${code}\n`));
