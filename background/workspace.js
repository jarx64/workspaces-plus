class Workspace {
  constructor(id, state) {
    this.id = id;

    if (state){
      this.name = state.name;
      // Toolbar icon for this workspace (one emoji); empty means the extension logo
      this.emoji = state.emoji || "";
      this.active = state.active;
      // Saved tabs ({url, title, cookieStoreId, active, pageState}).
      // Inactive workspace: the tabs closed when it was left. Active workspace: only tabs that could not be
      // reopened at all; they are kept and saved again with the live tabs on the next switch.
      this.hiddenTabs = state.hiddenTabs || [];
      // Active workspace only: URL backup of its live tabs, used if its window is lost (see recoverOrphanedWorkspaces)
      this.liveTabs = state.liveTabs || [];
      this.windowId = state.windowId;
    }
  }

  static async create(windowId, name, active, tabs = []) {
    const workspace = new Workspace(Util.generateUUID(), {
      name: name,
      active: active || false,
      hiddenTabs: tabs,
      windowId: windowId
    });

    await workspace.storeState();
    await WorkspaceStorage.registerWorkspaceToWindow(windowId, workspace.id);

    return workspace;
  }

  static async find(workspaceId) {
    const workspace = new Workspace(workspaceId);
    await workspace.refreshState();

    return workspace;
  }

  async rename(newName) {
    this.name = newName;
    await this.storeState();
  }

  async setEmoji(emoji) {
    this.emoji = emoji || "";
    await this.storeState();
  }

  // Live tabs when active, saved snapshots otherwise. Pinned tabs belong to every workspace.
  async getTabs() {
    if (this.active){
      return await browser.tabs.query({
        pinned: false,
        windowId: this.windowId
      });
    } else {
      return this.hiddenTabs;
    }
  }

  async toObject() {
    return {
      id: this.id,
      name: this.name,
      emoji: this.emoji,
      active: this.active,
      windowId: this.windowId,
      tabCount: (await this.getTabs()).length
    };
  }

  // Save the given tabs (URL, page state) and mark the workspace inactive. Returns the new entries.
  // The caller closes the tabs only after this has been stored, then calls rememberClosedTabs.
  async saveAndDeactivate(tabs) {
    const captured = await Promise.all(tabs.map(tab => PageState.captureTab(tab)));

    // Keep tabs that couldn't be reopened last time
    this.hiddenTabs = captured.concat(this.hiddenTabs);
    this.liveTabs = [];
    this.active = false;
    await this.storeState();

    return captured;
  }

  // After the saved tabs were closed: remember where Firefox keeps them, so they can be reopened with their state.
  // Only the closed-tab IDs are written, so this can't overwrite anything that changed in the meantime.
  async rememberClosedTabs(entries) {
    await PageState.rememberClosedTabs(entries);

    const sessionIds = new Map(entries.filter(entry => entry.sessionId).map(entry => [entry.uid, entry.sessionId]));
    if (sessionIds.size == 0) {
      return;
    }

    await WorkspaceStorage.updateWorkspaceState(this.id, state => {
      const hiddenTabs = (state.hiddenTabs || []).map(saved =>
        sessionIds.has(saved.uid) ? Object.assign({}, saved, {sessionId: sessionIds.get(saved.uid)}) : saved
      );
      return {hiddenTabs};
    });
  }

  // Bring the saved tabs back, in order. Tabs still in Firefox's recently-closed list are reopened from there
  // with their full state; the rest are recreated from their URL (unloaded until opened, except the active one).
  async show() {
    const entries = this.hiddenTabs.slice();

    if (entries.length == 0) {
      entries.push({url: undefined, active: true});
    }
    if (!entries.some(entry => entry.active)) {
      entries[entries.length - 1].active = true;
    }

    const tabForEntry = new Map();

    // 1. Firefox's recently closed tabs
    for (const entry of entries) {
      if (!entry.sessionId || tabForEntry.has(entry)) {
        continue;
      }

      const tab = await PageState.reopenClosedTab(entry.sessionId, this.windowId);
      if (!tab) {
        continue;
      }

      // Make sure Firefox gave back the tab we closed (two saved tabs can share an address)
      const entryId = await PageState.getEntryId(tab.id);
      const owner = entryId
        ? entries.find(candidate => candidate.uid === entryId && !tabForEntry.has(candidate))
        : (PageState.samePage(entry.tabUrl || entry.url, tab.url) ? entry : null);

      if (owner) {
        tabForEntry.set(owner, tab);
      } else {
        // Not one of ours: put it back where it came from
        await browser.tabs.remove(tab.id);
      }
    }

    // 2. Recreate the rest from their URL
    const notReopened = [];
    for (const entry of entries) {
      if (tabForEntry.has(entry)) {
        continue;
      }

      const tab = await this.reopenTab(entry);
      if (tab) {
        tabForEntry.set(entry, tab);
      } else if (!Util.isBlankURL(entry.url)) {
        notReopened.push(entry);
      }
    }

    // 3. Optional extra page state (scroll areas, open sections, media position...)
    for (const [entry, tab] of tabForEntry) {
      if (entry.pageState) {
        try {
          await PageState.setPending(tab.id, entry.url, entry.pageState);
        } catch (e) {
          console.warn("Workspaces+: could not attach page state", entry.url, e);
        }
      }
    }

    // 4. Original order and the tab that was in front
    const orderedTabs = entries.filter(entry => tabForEntry.has(entry)).map(entry => tabForEntry.get(entry));
    try {
      await browser.tabs.move(orderedTabs.map(tab => tab.id), {windowId: this.windowId, index: -1});
    } catch (e) {
      console.warn("Workspaces+: could not restore tab order", e);
    }
    const activeEntry = entries.find(entry => entry.active && tabForEntry.has(entry));
    if (activeEntry) {
      await browser.tabs.update(tabForEntry.get(activeEntry).id, {active: true});
    }

    // Never drop a saved tab: anything that couldn't be reopened stays saved
    this.hiddenTabs = notReopened;
    this.active = true;
    await this.storeState();
  }

  // Opens a saved tab. Falls back to a placeholder page that keeps the address when Firefox
  // won't let extensions open it. Returns null only if even that failed.
  async reopenTab(entry) {
    const url = Util.originalURL(entry.url);
    const active = Boolean(entry.active);
    const base = {windowId: this.windowId, active: active};

    if (Util.isBlankURL(url)) {
      return await Workspace.tryCreate(base);
    }

    const properties = Object.assign({url: url}, base);
    if (!active) {
      // Unloaded until the user opens it
      properties.discarded = true;
      if (entry.title) {
        properties.title = entry.title;
      }
    }

    return (entry.cookieStoreId && await Workspace.tryCreate(Object.assign({cookieStoreId: entry.cookieStoreId}, properties)))
      || await Workspace.tryCreate(properties)
      || await Workspace.tryCreate(Object.assign({url: Util.placeholderURL(url, entry.title)}, base));
  }

  static async tryCreate(properties) {
    try {
      return await browser.tabs.create(properties);
    } catch (e) {
      return null;
    }
  }

  // Forget the workspace (its saved tabs are discarded with it)
  async delete() {
    await WorkspaceStorage.deleteWorkspaceState(this.id);
    await WorkspaceStorage.unregisterWorkspaceToWindow(this.windowId, this.id);
  }

  async attachTab(tabSnapshot) {
    this.hiddenTabs.push(tabSnapshot);

    await this.storeState();
  }

  async detachTab(tab) {
    // We need to refresh the state because if the active workspace was switched we might have an old reference
    await this.refreshState();

    if (this.active){
      // If the workspace is currently active, simply remove the tab.
      await browser.tabs.remove(tab.id);
    } else {
      // Otherwise, forget it from hiddenTabs
      const index = this.hiddenTabs.findIndex(hiddenTab => hiddenTab.id == tab.id);
      if (index > -1){
        this.hiddenTabs.splice(index, 1);
        await this.storeState();
      }
    }
  }

  async refreshState() {
    const state = await WorkspaceStorage.fetchWorkspaceState(this.id);

    this.name = state.name;
    this.emoji = state.emoji || "";
    this.active = state.active;
    this.hiddenTabs = state.hiddenTabs || [];
    this.liveTabs = state.liveTabs || [];
    this.windowId = state.windowId;

    // For backwards compatibility
    if (!this.windowId){
      console.log("Backwards compatibility for",this.name);
      this.windowId = (await browser.windows.getCurrent()).id;
      await this.storeState();
    }
  }

  async storeState() {
    await WorkspaceStorage.storeWorkspaceState(this.id, {
      name: this.name,
      emoji: this.emoji,
      active: this.active,
      hiddenTabs: this.hiddenTabs,
      liveTabs: this.liveTabs,
      windowId: this.windowId
    });
  }
}
