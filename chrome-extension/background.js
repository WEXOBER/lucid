const ENDPOINT = "http://127.0.0.1:4789/api/browser-heartbeat";

async function sendHeartbeat() {
  try {
    // 1. Get the TRUE active tab in the last-focused Chrome window (never stuck on Window 1!)
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const active = activeTabs && activeTabs[0];

    // 2. Also detect any audible background tabs (e.g. YouTube/Kick/Meet playing audio in background!)
    const audibleTabs = await chrome.tabs.query({ audible: true });
    const bgAudible = (audibleTabs || [])
      .filter((t) => !t.incognito && t.url && (!active || t.id !== active.id))
      .map((t) => ({ url: t.url, title: t.title || "" }))
      .slice(0, 3);

    const payload = {
      url: active && !active.incognito ? active.url || "" : "",
      title: active && !active.incognito ? active.title || "" : "",
      audible: Boolean(active && active.audible),
      incognito: Boolean(active && active.incognito),
      bg_audible_tabs: bgAudible,
    };

    await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Lucid server may not be running — fail silently
  }
}

// Fire immediately on any tab switch, navigation, audio change, or window focus change
chrome.tabs.onActivated.addListener(() => sendHeartbeat());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url || info.title || info.audible !== undefined || info.status === "complete") {
    sendHeartbeat();
  }
});
chrome.windows.onFocusChanged.addListener(() => sendHeartbeat());

// Keep fresh heartbeat every 5s via setInterval + MV3 alarm fallback
setInterval(sendHeartbeat, 5000);
chrome.alarms.create("lucidHeartbeat", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "lucidHeartbeat") sendHeartbeat();
});

sendHeartbeat();
