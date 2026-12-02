const BackgroundLogic = {

  // Per-window promise so concurrent callers don't create several default workspaces
  pendingDefaultWorkspaces: new Map(),

  // Resolves when startup is done; message handlers wait for it
  ready: null,

  // Number of workspace operations (switch, clone, delete, move) in progress; the live-tab backup waits for them
  busy: 0,

  // Delay before looking for workspaces whose window is gone, so restored windows have their session data back
  ORPHAN_RECOVERY_DELAY_MS: 10000,

  init() {
    BackgroundLogic.ready = BackgroundLogic.startup();
  },

  async startup() {
    BackgroundLogic.initializeListeners();
    try {
      await PageState.init();
    } catch (e) {
      console.error("Workspaces+: page state setup failed", e);
    }

    try {
      await BackgroundLogic.reconcileAllWindows();
    } catch (e) {
      console.error("Workspaces+: reconcile failed", e);
    }

    BackgroundLogic.updateContextMenu();
    try {
      await BackgroundLogic.updateToolbarButtons();
    } catch (e) {
      console.error("Workspaces+: could not update badge", e);
    }

    BackgroundLogic.backupLiveTabs();
    setTimeout(() => {
      BackgroundLogic.recoverOrphanedWorkspaces()
        .catch(e => console.error("Workspaces+: recovering saved workspaces failed", e));
    }, BackgroundLogic.ORPHAN_RECOVERY_DELAY_MS);
  },

  initializeListeners() {
    // Closing a window no longer deletes its workspaces: they come back with the window if it is restored,
    // or are recovered into another window on the next start (see recoverOrphanedWorkspaces).

    // Keep the URL backup of the active workspaces' live tabs up to date
    browser.tabs.onCreated.addListener(BackgroundLogic.backupLiveTabs);
    browser.tabs.onRemoved.addListener(BackgroundLogic.backupLiveTabs);
    browser.tabs.onMoved.addListener(BackgroundLogic.backupLiveTabs);
    browser.tabs.onAttached.addListener(BackgroundLogic.backupLiveTabs);
    browser.tabs.onDetached.addListener(BackgroundLogic.backupLiveTabs);
    browser.tabs.onActivated.addListener(BackgroundLogic.backupLiveTabs);
    browser.tabs.onUpdated.addListener(BackgroundLogic.backupLiveTabs, {properties: ["url", "title", "pinned"]});

    browser.windows.onFocusChanged.addListener(windowId => {
      if (windowId != browser.windows.WINDOW_ID_NONE) {
        BackgroundLogic.updateContextMenu();
        BackgroundLogic.updateToolbarButtons();
      }
    });

    browser.tabs.onCreated.addListener(BackgroundLogic.updateContextMenu);
    browser.tabs.onRemoved.addListener(BackgroundLogic.updateContextMenu);

    browser.omnibox.onInputChanged.addListener(BackgroundLogic.handleAwesomebarSearch);
    browser.omnibox.onInputEntered.addListener(BackgroundLogic.handleAwesomebarSelection);
  },

  // ---- Workspaces ----

  async getWorkspacesForCurrentWindow() {
    return await BackgroundLogic.getWorkspacesForWindow(await BackgroundLogic.getCurrentWindowId());
  },

  async getWorkspacesForWindow(windowId) {
    const workspaces = await WorkspaceStorage.fetchWorkspacesForWindow(windowId);

    if (workspaces.length > 0) {
      return workspaces;
    }

    const pending = BackgroundLogic.pendingDefaultWorkspaces;
    if (!pending.has(windowId)) {
      pending.set(windowId,
        BackgroundLogic.createNewWorkspace(true, windowId).finally(() => pending.delete(windowId))
      );
    }

    return [await pending.get(windowId)];
  },

  async changeWorkspaceOrder(orderedWorkspaceIds) {
    const windowId = await BackgroundLogic.getCurrentWindowId();
    await WorkspaceStorage.changeWorkspaceOrder(windowId, orderedWorkspaceIds);
  },

  async getCurrentWorkspaceForWindow(windowId) {
    const workspaces = await BackgroundLogic.getWorkspacesForWindow(windowId);

    return workspaces.find(workspace => workspace.active) || workspaces[0];
  },

  async createNewWorkspace(active, windowId, tabs) {
    windowId = windowId || await BackgroundLogic.getCurrentWindowId();
    const nextNumber = (await WorkspaceStorage.fetchWorkspacesCountForWindow(windowId)) + 1;

    const workspace = await Workspace.create(windowId, `Workspace ${nextNumber}`, active || false, tabs);

    // Re-render context menu
    BackgroundLogic.updateContextMenu();
    await BackgroundLogic.updateToolbarButtons();

    return workspace;
  },

  async createNewWorkspaceAndSwitch(active) {
    const workspace = await BackgroundLogic.createNewWorkspace(active);
    await BackgroundLogic.switchToWorkspace(workspace.id);
  },

  async cloneWorkspaceAndSwitch() {
    return BackgroundLogic.whileBusy(() => BackgroundLogic.doCloneWorkspaceAndSwitch());
  },

  async doCloneWorkspaceAndSwitch() {
    const windowId = await BackgroundLogic.getCurrentWindowId();
    const currentWorkspace = await BackgroundLogic.getCurrentWorkspaceForWindow(windowId);

    // The clone starts with a snapshot (URL + page state) of every current tab
    const tabs = await currentWorkspace.getTabs();
    const snapshots = await Promise.all(tabs.map(tab => PageState.captureTab(tab)));

    const clone = await BackgroundLogic.createNewWorkspace(false, windowId, snapshots);
    await BackgroundLogic.switchToWorkspace(clone.id);
  },

  async whileBusy(operation) {
    BackgroundLogic.busy++;
    try {
      return await operation();
    } finally {
      BackgroundLogic.busy--;
      BackgroundLogic.backupLiveTabs();
    }
  },

  async switchToWorkspace(workspaceId) {
    return BackgroundLogic.whileBusy(() => BackgroundLogic.doSwitchToWorkspace(workspaceId));
  },

  async doSwitchToWorkspace(workspaceId) {
    const newWorkspace = await Workspace.find(workspaceId);
    const oldWorkspace = await BackgroundLogic.getCurrentWorkspaceForWindow(newWorkspace.windowId);

    if (oldWorkspace.id == newWorkspace.id) {
      // Nothing to do here
      return;
    }

    // 1. Save the tabs being left
    const oldTabs = await oldWorkspace.getTabs();
    const savedEntries = await oldWorkspace.saveAndDeactivate(oldTabs);

    // 2. Bring back the new workspace's tabs before closing the old ones, so the window never runs out of tabs
    await newWorkspace.show();

    // 3. Close the old tabs and remember where Firefox keeps them (in the background: Firefox lists them a moment later)
    if (oldTabs.length > 0) {
      await browser.tabs.remove(oldTabs.map(tab => tab.id));
      oldWorkspace.rememberClosedTabs(savedEntries)
        .catch(e => console.warn("Workspaces+: could not look up closed tabs", e));
    }

    BackgroundLogic.updateContextMenu();
    await BackgroundLogic.updateToolbarButtons();
  },

  async setWorkspaceEmoji(workspaceId, emoji) {
    const workspace = await Workspace.find(workspaceId);

    await workspace.setEmoji(Util.firstGrapheme(emoji));

    BackgroundLogic.updateContextMenu();
    await BackgroundLogic.updateToolbarButtons();
  },

  async renameWorkspace(workspaceId, workspaceName) {
    const workspace = await Workspace.find(workspaceId);

    await workspace.rename(workspaceName);

    // Re-render context menu
    BackgroundLogic.updateContextMenu();
    await BackgroundLogic.updateToolbarButtons();
  },

  async deleteWorkspace(workspaceId) {
    return BackgroundLogic.whileBusy(() => BackgroundLogic.doDeleteWorkspace(workspaceId));
  },

  async doDeleteWorkspace(workspaceId) {
    const workspaceToDelete = await Workspace.find(workspaceId);
    const windowId = workspaceToDelete.windowId;
    const currentWorkspace = await BackgroundLogic.getCurrentWorkspaceForWindow(windowId);

    if (currentWorkspace.id == workspaceId) {
      const nextWorkspaceId = await WorkspaceStorage.fetchNextWorkspaceId(windowId, workspaceId);
      await BackgroundLogic.switchToWorkspace(nextWorkspaceId);
    }

    await workspaceToDelete.delete();

    // Re-render context menu
    BackgroundLogic.updateContextMenu();
    await BackgroundLogic.updateToolbarButtons();
  },

  async moveTabToWorkspace(tab, destinationWorkspace) {
    return BackgroundLogic.whileBusy(() => BackgroundLogic.doMoveTabToWorkspace(tab, destinationWorkspace));
  },

  async doMoveTabToWorkspace(tab, destinationWorkspace) {
    const currentWorkspace = await BackgroundLogic.getCurrentWorkspaceForWindow(tab.windowId);

    if (destinationWorkspace.id == currentWorkspace.id) {
      return;
    }

    // Attach a snapshot of the tab (URL + page state) to the destination workspace
    const entry = await PageState.captureTab(tab);
    await destinationWorkspace.attachTab(entry);

    // If this is the last tab of the window, we need to switch workspaces
    const tabsInCurrentWindow = await browser.tabs.query({
      windowId: tab.windowId,
      pinned: false
    });

    if (tabsInCurrentWindow.length == 1) {
      await BackgroundLogic.switchToWorkspace(destinationWorkspace.id);
    }

    // Finally, detach tab from source workspace
    await currentWorkspace.detachTab(tab);

    // The tab is closed now: remember where Firefox keeps it, so it reopens with its state
    destinationWorkspace.rememberClosedTabs([entry])
      .catch(e => console.warn("Workspaces+: could not look up closed tab", e));
  },

  // ---- Startup ----

  async reconcileAllWindows() {
    const windows = await browser.windows.getAll({windowTypes: ["normal"]});

    for (const windowInfo of windows) {
      try {
        await BackgroundLogic.reconcileWindow(windowInfo.id);
      } catch (e) {
        console.error("Workspaces+: could not reconcile window", windowInfo.id, e);
      }
    }

    await WorkspaceStorage.removeAllLegacyWindowKeys();
  },

  // After a browser restart window IDs change: re-link the window's workspaces to its new ID.
  // Also moves the workspace list of <= 1.2.0 out of storage.local. Never deletes workspace states.
  async reconcileWindow(windowId) {
    let workspaceIds = await WorkspaceStorage.getWindowWorkspaceIds(windowId);
    if (!workspaceIds) {
      workspaceIds = await WorkspaceStorage.fetchLegacyWindowWorkspaceIds(windowId);
    }
    if (!workspaceIds) {
      // New window: a default workspace is created when it is first needed
      return;
    }

    const states = new Map();
    for (const workspaceId of workspaceIds) {
      const state = await WorkspaceStorage.fetchWorkspaceStateIfExists(workspaceId);
      if (state) {
        states.set(workspaceId, state);
      }
    }
    workspaceIds = workspaceIds.filter(workspaceId => states.has(workspaceId));

    // Exactly one active workspace
    const activeId = workspaceIds.find(workspaceId => states.get(workspaceId).active) || workspaceIds[0];

    for (const workspaceId of workspaceIds) {
      await WorkspaceStorage.storeWorkspaceState(workspaceId, Object.assign({}, states.get(workspaceId), {
        active: workspaceId == activeId,
        windowId: windowId
      }));
    }
    await WorkspaceStorage.setWindowWorkspaceIds(windowId, workspaceIds);
  },

  // ---- Data safety ----

  // URL backup of each window's active workspace. If that window is lost (closed, or not restored after a
  // restart), recoverOrphanedWorkspaces brings these URLs back.
  backupLiveTabs: Util.debounce(() => {
    BackgroundLogic.saveLiveTabsBackup()
      .catch(e => console.error("Workspaces+: backing up open tabs failed", e));
  }, 2000),

  async saveLiveTabsBackup() {
    if (BackgroundLogic.busy > 0) {
      // A workspace operation will trigger a new backup when it finishes
      return;
    }

    const windows = await browser.windows.getAll({windowTypes: ["normal"]});
    for (const windowInfo of windows) {
      const workspaces = await WorkspaceStorage.fetchWorkspacesForWindow(windowInfo.id);
      const activeWorkspace = workspaces.find(workspace => workspace.active);
      if (!activeWorkspace) {
        continue;
      }

      const tabs = await browser.tabs.query({windowId: windowInfo.id, pinned: false});
      if (BackgroundLogic.busy > 0) {
        return;
      }

      // Only touch the backup, and only while the workspace is still the active one
      await WorkspaceStorage.updateWorkspaceState(activeWorkspace.id, state =>
        state.active ? {liveTabs: tabs.map(tab => PageState.snapshotTab(tab))} : null
      );
    }
  },

  // Workspaces whose window is gone - closed, not restored after a restart, or keyed to an old window ID by
  // version 1.2.0 - are added to the current window as inactive "(recovered)" workspaces, so no saved URL is lost.
  // Workspaces without any saved tab carry no data and are left alone.
  async recoverOrphanedWorkspaces() {
    const windows = await browser.windows.getAll({windowTypes: ["normal"]});
    if (windows.length == 0) {
      return;
    }

    const linked = new Set();
    for (const windowInfo of windows) {
      ((await WorkspaceStorage.getWindowWorkspaceIds(windowInfo.id)) || []).forEach(id => linked.add(id));
    }

    const orphans = [];
    for (const [workspaceId, state] of await WorkspaceStorage.fetchAllWorkspaceStates()) {
      if (linked.has(workspaceId)) {
        continue;
      }

      // An active workspace's tabs were live: its URL backup holds them
      const tabs = (state.active ? (state.liveTabs || []) : []).concat(state.hiddenTabs || []);
      if (tabs.length > 0) {
        orphans.push({workspaceId, state, tabs});
      }
    }

    if (orphans.length == 0) {
      return;
    }

    let target;
    try {
      target = await browser.windows.getLastFocused({windowTypes: ["normal"]});
    } catch (e) {
      target = windows[0];
    }

    // Make sure the window has its own active workspace before adding inactive ones
    await BackgroundLogic.getWorkspacesForWindow(target.id);

    for (const {workspaceId, state, tabs} of orphans) {
      const name = state.name || "Workspace";
      await WorkspaceStorage.storeWorkspaceState(workspaceId, {
        name: name.endsWith("(recovered)") ? name : `${name} (recovered)`,
        emoji: state.emoji || "",
        active: false,
        hiddenTabs: tabs,
        liveTabs: [],
        windowId: target.id
      });
      await WorkspaceStorage.registerWorkspaceToWindow(target.id, workspaceId);
    }

    console.info(`Workspaces+: recovered ${orphans.length} workspace(s) with saved tabs`);
    BackgroundLogic.updateContextMenu();
  },

  async getCurrentWindowId() {
    const currentWindow = await browser.windows.getCurrent();

    return currentWindow.id;
  },

  // ---- Context menu ----

  async initializeContextMenu() {
    const menuId = Util.generateUUID();

    browser.menus.create({
      id: menuId,
      title: "Send Tab to Workspace",
      contexts: ["tab"]
    });

    const workspaces = await BackgroundLogic.getWorkspacesForCurrentWindow();
    const workspaceObjects = await Promise.all(workspaces.map(workspace => workspace.toObject()));
    workspaceObjects.forEach(workspace => {
      browser.menus.create({
        title: `${workspace.emoji ? workspace.emoji + " " : ""}${workspace.name} (${workspace.tabCount} tabs)`,
        parentId: menuId,
        id: workspace.id,
        enabled: !workspace.active,
        onclick: BackgroundLogic.handleContextMenuClick
      });
    });

    browser.menus.create({
      parentId: menuId,
      type: "separator"
    });

    browser.menus.create({
      title: "Create new workspace",
      parentId: menuId,
      id: "new-" + menuId,
      onclick: BackgroundLogic.handleContextMenuClick
    });
  },

  updateContextMenu: Util.debounce(async () => {
    await browser.menus.removeAll();
    await BackgroundLogic.initializeContextMenu();
  }, 250),

  async handleContextMenuClick(menu, tab) {
    var destinationWorkspace;

    if (menu.menuItemId.substring(0, 3) == "new") {
      destinationWorkspace = await BackgroundLogic.createNewWorkspace(false, tab.windowId);
    } else {
      destinationWorkspace = await Workspace.find(menu.menuItemId);
    }

    await BackgroundLogic.moveTabToWorkspace(tab, destinationWorkspace);
  },

  // ---- Omnibox ----

  async handleAwesomebarSearch(text, suggest) {
    suggest(await BackgroundLogic.searchTabs(text));
  },

  async handleAwesomebarSelection(content, disposition) {
    let windowId, workspaceId, position;
    [windowId, workspaceId, position] = content.split(':');

    await browser.windows.update(parseInt(windowId), {focused: true});

    const workspace = await Workspace.find(workspaceId);
    await BackgroundLogic.switchToWorkspace(workspace.id);

    // Tabs are recreated in their saved order, so the position within the workspace still matches
    const tabs = await browser.tabs.query({
      windowId: parseInt(windowId),
      pinned: false
    });
    const tab = tabs[parseInt(position)];

    if (tab) {
      await browser.tabs.update(tab.id, {active: true});
    }
  },

  async searchTabs(text) {
    if (text.length < 3) {
      return [];
    }

    const windows = await browser.windows.getAll({windowTypes: ['normal']})
    const promises = windows.map(windowInfo => BackgroundLogic.searchTabsInWindow(text, windowInfo.id));

    return Util.flattenArray(await Promise.all(promises));
  },

  async searchTabsInWindow(text, windowId) {
    const suggestions = [];

    const workspaces = await BackgroundLogic.getWorkspacesForWindow(windowId);
    const promises = workspaces.map(async workspace => {
      const tabs = await workspace.getTabs();
      tabs.forEach((tab, position) => {
        if (tab.title && Util.matchesQuery(tab.title, text)) {
          suggestions.push({
            content: `${windowId}:${workspace.id}:${position}`,
            description: tab.title
          });
        }
      });
    });

    await Promise.all(promises);
    return suggestions;
  },

  // Toolbar button of every window: the active workspace's emoji (or the extension logo) and its name badge.
  // Set per window, so windows shown side by side each show their own workspace.
  async updateToolbarButtons() {
    browser.browserAction.setBadgeBackgroundColor({color: "#121212"});

    for (const windowInfo of await browser.windows.getAll({windowTypes: ["normal"]})) {
      try {
        // Doesn't create a default workspace: a window still being restored gets its own back first
        const workspaces = await WorkspaceStorage.fetchWorkspacesForWindow(windowInfo.id);
        const workspace = workspaces.find(candidate => candidate.active) || workspaces[0];
        const windowId = windowInfo.id;

        await browser.browserAction.setBadgeText({
          windowId,
          text: workspace ? workspace.name.toUpperCase().substring(0, 4) : ""
        });
        await browser.browserAction.setIcon({
          windowId,
          // null resets the window to the extension logo
          imageData: workspace && workspace.emoji ? BackgroundLogic.emojiImageData(workspace.emoji) : null
        });
      } catch (e) {
        // The window was closed meanwhile
      }
    }
  },

  emojiIcons: new Map(),

  // The emoji drawn as toolbar icon images (16px, and 32px for HiDPI screens)
  emojiImageData(emoji) {
    if (!BackgroundLogic.emojiIcons.has(emoji)) {
      const icons = {};
      for (const size of [16, 32]) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        // Firefox ships Twemoji Mozilla, so colour emoji render on every platform
        context.font = `${Math.round(size * 0.85)}px "Twemoji Mozilla", "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;

        // Centre the glyph itself, not its text box
        const box = context.measureText(emoji);
        const x = (size - (box.actualBoundingBoxRight - box.actualBoundingBoxLeft)) / 2 + box.actualBoundingBoxLeft;
        const y = (size - (box.actualBoundingBoxAscent + box.actualBoundingBoxDescent)) / 2 + box.actualBoundingBoxAscent;
        context.fillText(emoji, x, y);

        icons[size] = context.getImageData(0, 0, size, size);
      }
      BackgroundLogic.emojiIcons.set(emoji, icons);
    }
    return BackgroundLogic.emojiIcons.get(emoji);
  },
};

BackgroundLogic.init();
