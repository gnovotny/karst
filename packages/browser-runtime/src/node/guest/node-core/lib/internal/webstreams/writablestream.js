const WritableStream = globalThis.WritableStream;
const WritableStreamDefaultWriter = globalThis.WritableStreamDefaultWriter;
const WritableStreamDefaultController = globalThis.WritableStreamDefaultController;

function isWritableStream(value) {
  return value instanceof WritableStream;
}

function isWritableStreamLocked(stream) {
  return stream.locked;
}

async function writableStreamClose(stream) {
  await stream.close();
}

async function writableStreamAbort(stream, reason) {
  await stream.abort(reason);
}

// `internal/webstreams/adapters` (`Writable.fromWeb`, `Duplex.fromWeb`) counts each write on a
// tracker that settles when its pending writes do.
function writableStreamDefaultWriterWriteWithRequest(writer, chunk, request) {
  request.pending++;
  writer.write(chunk).then(
    () => request.resolve(),
    (error) => request.reject(error),
  );
}

export {
  WritableStream,
  WritableStreamDefaultWriter,
  WritableStreamDefaultController,
  isWritableStream,
  isWritableStreamLocked,
  writableStreamClose,
  writableStreamAbort,
  writableStreamDefaultWriterWriteWithRequest,
};

export default {
  WritableStream,
  WritableStreamDefaultWriter,
  WritableStreamDefaultController,
  isWritableStream,
  isWritableStreamLocked,
  writableStreamClose,
  writableStreamAbort,
  writableStreamDefaultWriterWriteWithRequest,
};
