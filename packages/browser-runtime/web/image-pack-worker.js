// Its versioned image Service Worker URL gives this Worker the image Service Worker's controller.
self.onmessage = async ({ data }) => {
  try {
    const response = await fetch(new URL(`../${data.path}`, self.location.href));
    if (!response.ok) throw new Error(`late image pack HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    self.postMessage({ bytes }, [bytes]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
