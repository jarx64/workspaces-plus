// Bringing tabs back with their state after a workspace switch closed them. Two layers:
//
// 1. Firefox's own session store (always on, no extra permission). Before a tab is closed it gets a unique
//    tag; after closing, its entry in Firefox's "recently closed tabs" list is remembered. Switching back
//    reopens it from there, like Ctrl+Shift+T: back/forward history, scroll position and form input included.
//    Firefox only keeps the last ~25 closed tabs per window, so older tabs are recreated from their URL.
//
// 2. Optional page-state capture (only after the user grants the optional "all websites" permission from the
//    popup). A content script records scroll areas, form input, editable text, open sections, media position
//    and focus, so tabs recreated from their URL get that state back too.
const PageState = {

  PERMISSION: {origins: ["<all_urls>"]},
  PENDING_KEY: "pendingPageState",
  ENTRY_KEY: "workspacesEntryId",
  CAPTURE_TIMEOUT_MS: 2000,
  CONTENT_SCRIPT: "/content/pageState.js",

  // Whether the optional permission is granted (layer 2)
  enabled: false,
  contentScriptRegistration: null,

  // Tabs whose pending state is being claimed right now
  claiming: new Set(),

  async init() {
    browser.permissions.onAdded.addListener(PageState.updateEnabled);
    browser.permissions.onRemoved.addListener(PageState.updateEnabled);
    await PageState.updateEnabled();
  },

  // Turn layer 2 on/off as the optional permission is granted or revoked
  async updateEnabled() {
    PageState.enabled = await browser.permissions.contains(PageState.PERMISSION);

    if (PageState.enabled && !PageState.contentScriptRegistration) {
      // Registered at runtime rather than declared in manifest.json, so it doesn't require the permission up front
      PageState.contentScriptRegistration = await browser.contentScripts.register({
        matches: ["<all_urls>"],
        js: [{file: PageState.CONTENT_SCRIPT}],
        runAt: "document_end"
      });
    } else if (!PageState.enabled && PageState.contentScriptRegistration) {
      await PageState.contentScriptRegistration.unregister();
      PageState.contentScriptRegistration = null;
    }
  },

  // URL-only snapshot of a tab. Never throws, so a tab's address is always kept.
  snapshotTab(tab) {
    return {
      id: tab.id,
      url: Util.originalURL(tab.url),
      title: Util.originalTitle(tab.url, tab.title),
      cookieStoreId: tab.cookieStoreId,
      active: tab.active
    };
  },

  // Snapshot of a tab that is about to be closed. Never throws: the URL is always kept.
  async captureTab(tab) {
    const entry = PageState.snapshotTab(tab);
    entry.uid = Util.generateUUID();
    // The address as Firefox will list it among recently closed tabs
    entry.tabUrl = tab.url;

    // Tag the tab so it can be recognised when Firefox reopens it
    try {
      await browser.sessions.setTabValue(tab.id, PageState.ENTRY_KEY, entry.uid);
    } catch (e) {
      // Recognised by its address instead
    }

    try {
      const pageState = await PageState.capture(tab);
      if (pageState) {
        entry.pageState = pageState;
      }
    } catch (e) {
      console.warn("Workspaces+: saving page state failed, keeping the URL only", tab.url, e);
    }

    return entry;
  },

  async capture(tab) {
    // A recreated tab that hasn't been restored yet still holds the state we gave it: keep that
    const pending = await PageState.getPending(tab.id);
    const pendingState = pending && PageState.samePage(pending.url, tab.url) ? pending.state : null;

    if (!PageState.enabled || tab.discarded || !PageState.isScriptable(tab.url)) {
      return pendingState;
    }

    try {
      // Also works while slow subresources (ads, long-lived connections) keep the tab "loading"
      const state = await PageState.withTimeout(
        PageState.run(tab.id, "WorkspacesPageState.capture()"),
        PageState.CAPTURE_TIMEOUT_MS
      );
      return PageState.isEmpty(state) ? pendingState : state;
    } catch (e) {
      // Privileged page, reader mode, PDF viewer, or the page didn't answer in time
      console.warn("Workspaces+: could not capture page state", tab.url, e);
      return pendingState;
    }
  },

  // ---- Layer 1: Firefox's recently closed tabs ----

  // After the given entries' tabs were closed, remember where Firefox keeps each of them.
  // Firefox adds closed tabs to its list a moment after tabs.remove() resolves, so retry briefly.
  async rememberClosedTabs(entries) {
    const used = new Set();
    // Firefox doesn't keep blank new tabs in its closed list
    let unmatched = entries.filter(entry => entry.tabUrl && !Util.isBlankURL(entry.tabUrl));

    for (let attempt = 0; attempt < 10 && unmatched.length > 0; attempt++) {
      if (attempt > 0) {
        await new Promise(resolve => setTimeout(resolve, 200));
      }

      let closedTabs;
      try {
        closedTabs = (await browser.sessions.getRecentlyClosed())
          .filter(item => item.tab)
          .map(item => item.tab);
      } catch (e) {
        return;
      }

      for (const entry of unmatched) {
        const match = closedTabs.find(closedTab => !used.has(closedTab.sessionId) && closedTab.url === entry.tabUrl);
        if (match) {
          used.add(match.sessionId);
          entry.sessionId = match.sessionId;
        }
      }
      unmatched = unmatched.filter(entry => !entry.sessionId);
    }
  },

  // Reopen a closed tab through Firefox. Returns the tab, or null if Firefox no longer has it.
  async reopenClosedTab(sessionId, windowId) {
    let session;
    try {
      session = await browser.sessions.restore(sessionId);
    } catch (e) {
      return null;
    }

    const tab = session && session.tab;
    if (!tab) {
      return null;
    }
    if (tab.windowId !== windowId) {
      await browser.tabs.move(tab.id, {windowId, index: -1});
    }
    return tab;
  },

  async getEntryId(tabId) {
    try {
      return await browser.sessions.getTabValue(tabId, PageState.ENTRY_KEY);
    } catch (e) {
      return undefined;
    }
  },

  // ---- Layer 2: restoring captured page state ----

  // Remember the state for a reopened tab; the page claims it when its DOM is ready
  async setPending(tabId, url, state) {
    if (!PageState.enabled) {
      return;
    }

    await browser.sessions.setTabValue(tabId, PageState.PENDING_KEY, {url, state});

    // The page may have become ready before the state was attached: ask it to claim again.
    // Fails harmlessly while the tab still shows its initial blank document or is unloaded.
    browser.tabs.executeScript(tabId, {code: "WorkspacesPageState.claimAndRestore()", runAt: "document_end"})
      .catch(() => {});
  },

  async getPending(tabId) {
    try {
      return await browser.sessions.getTabValue(tabId, PageState.PENDING_KEY);
    } catch (e) {
      return undefined;
    }
  },

  // Hands out a tab's pending state exactly once. Returns null when there is nothing to restore.
  async claim(tab) {
    // The content script and setPending's retry can both ask for the same tab
    if (PageState.claiming.has(tab.id)) {
      return null;
    }
    PageState.claiming.add(tab.id);

    let pending;
    try {
      pending = await PageState.getPending(tab.id);
      if (pending) {
        // Later navigations or reloads in this tab must not be touched
        await browser.sessions.removeTabValue(tab.id, PageState.PENDING_KEY);
      }
    } finally {
      PageState.claiming.delete(tab.id);
    }

    if (!pending) {
      return null;
    }

    if (!PageState.samePage(pending.url, tab.url)) {
      console.warn("Workspaces+: tab ended up on a different page, not restoring state", pending.url, tab.url);
      return null;
    }

    return pending.state;
  },

  async run(tabId, code) {
    await browser.tabs.executeScript(tabId, {file: PageState.CONTENT_SCRIPT, runAt: "document_end"});
    const [result] = await browser.tabs.executeScript(tabId, {code, runAt: "document_end"});

    return result;
  },

  withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))
    ]);
  },

  isScriptable(url) {
    return /^(https?|file|ftp):/.test(url || "");
  },

  isEmpty(state) {
    if (!state) {
      return true;
    }
    const any = list => Array.isArray(list) && list.length > 0;
    return !state.scrollX && !state.scrollY && !state.focus &&
      !any(state.fields) && !any(state.scrollAreas) && !any(state.editables) && !any(state.media) &&
      !(state.details || []).some(details => details.open);
  },

  // Same page if origin and path match: redirects often add/remove query parameters or the fragment
  samePage(a, b) {
    try {
      const urlA = new URL(a);
      const urlB = new URL(b);
      return urlA.origin === urlB.origin && urlA.pathname.replace(/\/$/, "") === urlB.pathname.replace(/\/$/, "");
    } catch (e) {
      return false;
    }
  }
};
