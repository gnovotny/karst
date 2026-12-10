// `internalBinding('stream_wrap')`.
// `internal/webstreams/adapters` and `internal/stream_base_commons` read it at load. The state
// vector is Node's `Int32Array`: `kReadBytesOrError` holds negative errors such as `UV_EOF`.

class WriteWrap {
  async = false;
  handle: unknown = null;
  oncomplete: ((status: number) => void) | null = null;
}

class ShutdownWrap {
  handle: unknown = null;
  oncomplete: ((status: number) => void) | null = null;
}

export default {
  WriteWrap,
  ShutdownWrap,
  kReadBytesOrError: 0,
  kArrayBufferOffset: 1,
  kBytesWritten: 2,
  kLastWriteWasAsync: 3,
  kLastWriteErr: 4,
  streamBaseState: new Int32Array(5),
};
