/**
 * The program runtime module: the program client mount with its
 * binding, linker, qualification, interpreter and Solid adapter. It is a frozen project-shell
 * asset of its own, loaded by the page's program lifecycle controller on the first mount; neither
 * the served client library nor the project shell carries it. It imports no Solid package: the
 * adapter binds Solid through the served library namespace the installed image reports, so the
 * page runs exactly one Solid runtime.
 */
export { mountProgramClient } from "@karst/client-runtime/program-client-mount";
/** Live placement of attached programs, prepared then committed. */
export { prepareProgramAttachment } from "@karst/client-runtime/program-attachment-activation";
