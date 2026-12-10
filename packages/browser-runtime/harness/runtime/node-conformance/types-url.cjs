const { types } = require("util");
const url = require("url");
const path = require("path");
const { check, report } = require("./common.cjs");
// S3
check("isProxy proxy", () => types.isProxy(new Proxy({}, {})));
check("isProxy revocable", () => types.isProxy(Proxy.revocable({}, {}).proxy));
check("isProxy plain", () => types.isProxy({}));
check("isProxy function proxy", () => types.isProxy(new Proxy(function () {}, {})));
check("isMap fake tag", () => types.isMap({ [Symbol.toStringTag]: "Map" }));
check("isMap real with tag overwritten", () => {
  const m = new Map();
  Object.defineProperty(m, Symbol.toStringTag, { value: "x" });
  return types.isMap(m);
});
check("isSet fake tag", () => types.isSet({ [Symbol.toStringTag]: "Set" }));
check("isDate fake", () => types.isDate(Object.create(Date.prototype)));
check("isDate real", () => types.isDate(new Date(0)));
check("isRegExp fake", () => types.isRegExp({ [Symbol.toStringTag]: "RegExp" }));
check("isNativeError fake", () => types.isNativeError(Object.create(Error.prototype)));
check("isNativeError real", () => types.isNativeError(new TypeError("x")));
check("isPromise fake", () => types.isPromise(Object.create(Promise.prototype)));
check("isPromise real", () => types.isPromise(Promise.resolve()));
check("isMap reads no property", () => {
  let read = false;
  const p = new Proxy(
    {},
    {
      get() {
        read = true;
        return undefined;
      },
    },
  );
  types.isMap(p);
  return read;
});
// S5
check("pathToFileURL hash", () => url.pathToFileURL("/a/b#c.txt").href);
check("pathToFileURL query", () => url.pathToFileURL("/a/b?x").href);
check("pathToFileURL percent", () => url.pathToFileURL("/a/100%.txt").href);
check(
  "pathToFileURL relative resolves",
  () => url.pathToFileURL("rel/x.js").href === url.pathToFileURL(path.resolve("rel/x.js")).href,
);
check("fileURLToPath host", () => url.fileURLToPath("file://host/etc/passwd"));
check("fileURLToPath encoded slash", () => url.fileURLToPath("file:///a%2Fb"));
check("fileURLToPath round trip", () => url.fileURLToPath(url.pathToFileURL("/a/b#c 100%.txt")));
// IDNA and url.format over the binding.
check("url.parse refused host", () => url.parse("http://\u0080x/").hostname);
check("url.parse IPv4 number kept", () => url.parse("http://2130706433/").hostname);
check("url.parse Unicode host", () => url.parse("http://M\u00fcnchen.de/").hostname);
check("domainToASCII", () => url.domainToASCII("m\u00fcnchen.de"));
check("domainToASCII fullwidth x", () => url.domainToASCII("\uff58"));
check("domainToASCII refused", () => url.domainToASCII("xn--iñvalid.com"));
check("domainToUnicode", () => url.domainToUnicode("xn--mnchen-3ya.de"));
check("format unicode", () =>
  url.format(new URL("http://u:p@xn--mnchen-3ya.de:81/a?b#c"), { unicode: true }),
);
check("format unicode password only", () =>
  url.format(new URL("http://:pw@xn--mnchen-3ya.de/"), { unicode: true }),
);
check("format no auth search fragment", () =>
  url.format(new URL("http://u:p@a.de/x?y#z"), { auth: false, search: false, fragment: false }),
);
report();
