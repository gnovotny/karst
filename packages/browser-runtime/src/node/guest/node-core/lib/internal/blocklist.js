// `net.BlockList` refuses KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: no Karst run reaches it (stage 1 §6). `isBlockList` refuses too:
// it is what a `blockList` socket or server option reaches first.
import { unavailableMember } from "../../../builtins/unavailable-builtin";

export const BlockList = unavailableMember("net.BlockList");
BlockList.isBlockList = BlockList;

export default { BlockList };
