// re-export the npm 'buffer' polyfill. builtins/buffer.ts then re-exports this.
// keep this independent from builtins/buffer.ts so the two don't form a cycle.
import bufferModule from "buffer";

export const Buffer = bufferModule.Buffer;

// node takes a Buffer or any Uint8Array as the argument of `equals` and the target of `copy`; the
// polyfill throws for anything but its own Buffer. A view over the same memory keeps `copy`
// writing into the caller's array.
const asBuffer = (value) =>
  value instanceof Uint8Array && !Buffer.isBuffer(value)
    ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
    : value;
const polyfillEquals = Buffer.prototype.equals;
const polyfillCopy = Buffer.prototype.copy;
Buffer.prototype.equals = function equals(other) {
  return polyfillEquals.call(this, asBuffer(other));
};
Buffer.prototype.copy = function copy(target, ...rest) {
  return polyfillCopy.call(this, asBuffer(target), ...rest);
};
export const SlowBuffer = bufferModule.SlowBuffer;
export const INSPECT_MAX_BYTES = bufferModule.INSPECT_MAX_BYTES;
export const kMaxLength = bufferModule.kMaxLength;
export const Blob = bufferModule.Blob;
export const File = bufferModule.File;
export const constants = bufferModule.constants;

export default bufferModule;
