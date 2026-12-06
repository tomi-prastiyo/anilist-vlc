const DEFAULT_PORT = 47392;

async function getDesktopBaseUrl() {
  const result = await chrome.storage.local.get(['desktop_port']);
  const port = Number(result?.desktop_port);
  const resolvedPort =
    Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
  return `http://127.0.0.1:${resolvedPort}`;
}

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.type === 'SYNC_DATA') {
    getDesktopBaseUrl()
      .then((baseUrl) =>
        fetch(`${baseUrl}/api/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request.data),
        }),
      )
      .then((res) => res.json())
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) =>
        sendResponse({ success: false, error: err?.message || String(err) }),
      );
    return true;
  }

  if (request.type === 'CHECK_HEALTH') {
    getDesktopBaseUrl()
      .then((baseUrl) => fetch(`${baseUrl}/api/health`))
      .then((res) => res.json())
      .then((data) => sendResponse({ online: Boolean(data?.ok), data }))
      .catch(() => sendResponse({ online: false }));
    return true;
  }

  return false;
});
