const BASE_URL = "http://127.0.0.1:4789";
const HEARTBEAT_URL = `${BASE_URL}/api/browser-heartbeat`;
const EXT_VERSION = "2.1.0";

let cachedShield = {
  active: false,
  enabled: true,
  smart_yt_study: true,
  is_bedtime: false,
  goal_reached: false,
  blocked_domains: [],
  active_passes: {},
};

const recentlyRedirected = new Map();

function normalizeHost(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    let h = (u.hostname || "").toLowerCase();
    if (h === "127.0.0.1" || h === "localhost") return "";
    if (h.startsWith("www.")) h = h.slice(4);
    if (h.startsWith("m.")) h = h.slice(2);
    return h;
  } catch {
    return "";
  }
}

function getBlockedMatch(rawUrl, shield) {
  if (!shield || !shield.active) return "";
  const host = normalizeHost(rawUrl);
  if (!host) return "";
  const blocked = shield.blocked_domains || [];
  const passes = shield.active_passes || {};
  const nowSec = Date.now() / 1000;

  for (const dom of blocked) {
    if (!dom) continue;
    if (host === dom || host.endsWith("." + dom)) {
      const passObj = passes[dom];
      if (passObj && Number(passObj.expires_at || 0) > nowSec) {
        return ""; // Temporary 1/5/10 min pass still valid!
      }
      return dom;
    }
  }
  return "";
}

async function refreshShieldNow() {
  try {
    const res = await fetch(`${BASE_URL}/api/shield`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.active === "boolean") {
        cachedShield = data;
      }
    }
  } catch {
    // ignore
  }
}

async function checkSmartYouTubeAllowed(url, title) {
  try {
    const res = await fetch(`${BASE_URL}/api/shield/check-url`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: url || "", title: title || "" }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.allow);
  } catch {
    return false;
  }
}

async function enforceTab(tab, verifyLive = false) {
  if (!tab || !tab.id || !tab.url) return;
  let matchedDom = getBlockedMatch(tab.url, cachedShield);
  if (!matchedDom) return;

  // Verify live (<3ms localhost) so fresh passes or just-completed bottles NEVER get falsely bounced!
  if (verifyLive) {
    await refreshShieldNow();
    matchedDom = getBlockedMatch(tab.url, cachedShield);
    if (!matchedDom) return;
  }

  // Smart Educational YouTube Study Exception (only during daytime focus, NEVER for Shorts/Homepage/Bedtime!)
  if (
    matchedDom === "youtube.com" &&
    cachedShield.smart_yt_study &&
    !cachedShield.is_bedtime
  ) {
    const lowUrl = String(tab.url || "").toLowerCase();
    if (
      (lowUrl.includes("youtube.com/watch") || lowUrl.includes("youtu.be/")) &&
      !lowUrl.includes("/shorts/")
    ) {
      const allowed = await checkSmartYouTubeAllowed(tab.url, tab.title || "");
      if (allowed) return;
    }
  }

  // Debounce double-redirects within 1200ms for the same tab
  const last = recentlyRedirected.get(tab.id) || 0;
  if (Date.now() - last < 1200) return;
  recentlyRedirected.set(tab.id, Date.now());

  const gateUrl =
    `${BASE_URL}/blocked.html?domain=${encodeURIComponent(matchedDom)}` +
    `&target=${encodeURIComponent(tab.url)}`;
  chrome.tabs.update(tab.id, { url: gateUrl }).catch(() => {});
}

async function enforceAllTabs() {
  if (!cachedShield || !cachedShield.active) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs || []) {
      await enforceTab(tab, false);
    }
  } catch {
    // ignore
  }
}

async function sendHeartbeat() {
  try {
    const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const active = activeTabs && activeTabs[0];

    const audibleTabs = await chrome.tabs.query({ audible: true });
    const bgAudible = (audibleTabs || [])
      .filter((t) => !t.incognito && t.url && (!active || t.id !== active.id))
      .map((t) => ({ url: t.url, title: t.title || "" }))
      .slice(0, 3);

    const payload = {
      ext_version: EXT_VERSION,
      url: active && !active.incognito ? active.url || "" : "",
      title: active && !active.incognito ? active.title || "" : "",
      audible: Boolean(active && active.audible),
      incognito: Boolean(active && active.incognito),
      bg_audible_tabs: bgAudible,
    };

    const res = await fetch(HEARTBEAT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.shield) {
        cachedShield = data.shield;
        await enforceAllTabs();
      }
    }
  } catch {
    // Lucid server not running — fail silently without blocking anything
  }
}

// Instant zero-latency redirect on navigation, YouTube title load & tab switch
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.title) {
    enforceTab({ id: tabId, url: info.url || tab?.url || "", title: info.title || tab?.title || "" }, true);
  }
  if (info.url || info.title || info.audible !== undefined || info.status === "complete") {
    sendHeartbeat();
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    await enforceTab(tab, true);
  } catch {
    // ignore
  }
  sendHeartbeat();
});

chrome.windows.onFocusChanged.addListener(() => sendHeartbeat());

// Keep fresh shield state & expire temporary 1/5/10 min passes cleanly every 3 seconds
setInterval(sendHeartbeat, 3000);
chrome.alarms.create("lucidHeartbeat", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "lucidHeartbeat") sendHeartbeat();
});

sendHeartbeat();
