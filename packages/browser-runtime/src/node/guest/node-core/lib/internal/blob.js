import { unavailableMember } from "../../../builtins/unavailable-builtin";
function isBlob(value) {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

// `fs.openAsBlob` (`lib/fs.js`): not offered.
const createBlobFromFilePath = unavailableMember("fs.openAsBlob");

export { isBlob, createBlobFromFilePath };

export default {
  isBlob,
  createBlobFromFilePath,
};
