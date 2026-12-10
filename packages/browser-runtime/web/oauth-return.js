const CHANNEL = "host.oauth-return.v1";
/** How long the page waits before it shows the paste instructions. */
const WAIT_MS = 5000;

const status = document.getElementById("status");
const fallback = document.getElementById("fallback");
const address = document.getElementById("address");
const url = new URL(location.href);
const answer = returnedAddress(url);

/** The address the panel answers Pi with: the loopback callback, or this page's own URL. */
function returnedAddress(page) {
  const callback = page.searchParams.get("callback");
  if (callback === null) return page.searchParams.get("code") ? page.href : null;
  try {
    const returned = new URL(callback);
    const loopback =
      returned.protocol === "http:" &&
      (returned.hostname === "127.0.0.1" || returned.hostname === "localhost");
    return loopback && (returned.searchParams.has("code") || returned.searchParams.has("error"))
      ? returned.href
      : null;
  } catch {
    return null;
  }
}

if (answer === null) {
  status.textContent = "No sign-in code was received. Try logging in again.";
} else {
  const id = crypto.randomUUID();
  const channel = new BroadcastChannel(CHANNEL);
  const timer = setTimeout(() => {
    status.textContent = "Sign-in was not automatically acknowledged.";
    address.textContent = answer;
    fallback.hidden = false;
  }, WAIT_MS);
  channel.onmessage = ({ data }) => {
    if (data?.type !== "received" || data.id !== id) return;
    clearTimeout(timer);
    channel.close();
    fallback.hidden = true;
    history.replaceState(null, "", url.pathname);
    status.textContent = "Sign-in sent to the active tab. You can close this one.";
  };
  channel.postMessage({ type: "return", id, url: answer });
}
