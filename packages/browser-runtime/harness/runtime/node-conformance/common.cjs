// Shared by the conformance scripts: each case records a value or the thrown error's code, and the
// script prints one `RESULT` line. Run under Node for the expected answer and under node-worker for
// the actual one.
const results = {};
function check(name, fn) {
  try {
    results[name] = { value: fn() };
  } catch (error) {
    results[name] = { code: error?.code ?? error?.name ?? String(error) };
  }
}
async function checkAsync(name, fn) {
  try {
    results[name] = { value: await fn() };
  } catch (error) {
    results[name] = { code: error?.code ?? error?.name ?? String(error) };
  }
}
function report() {
  process.stdout.write(`RESULT ${JSON.stringify(results)}\n`);
}
module.exports = { check, checkAsync, report };
