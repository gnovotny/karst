# packages/helm

Helm will be heavily redesigned, so a test that expects an element in a certain place only slows
that work. Test Helm's behavior below the DOM: reducers, protocol codecs, channels, pure helpers,
and the service routes. Layout, element placement, tab order, labels and click-through UI flow
stay untested.

When a Helm UI change breaks a placement or flow assertion, delete the assertion. When such a test
guards real logic (secret handling, paste validation, buffers), move that logic into a pure
function and test the function.
