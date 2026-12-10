// Build the immutable browser runtime image and print its release version.
import { buildImage, imageTree } from "./image";

if (process.argv.length > 2) throw new TypeError("image takes no runtime argument");
const boot = await buildImage();
console.log(`${boot.version}  ${boot.packs.length} packs  ${imageTree()}`);
