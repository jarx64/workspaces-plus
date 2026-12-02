// Storage layer.
//  - Workspace state (name, active, saved tabs, windowId) lives in storage.local, keyed by the workspace UUID.
//  - The ordered workspace list of a window is stored with the sessions API so it follows the window
//    across browser restarts (when window IDs change).
const WorkspaceStorage = {

  WINDOW_WORKSPACES_KEY: "workspaceIds",

  // ---- Workspace state ----

  async fetchWorkspaceState(workspaceId) {
    const state = await WorkspaceStorage.fetchWorkspaceStateIfExists(workspaceId);

    if (state) {
      return state;
    } else {
      throw `Workspace ${workspaceId} has no state.`;
    }
  },

  async fetchWorkspaceStateIfExists(workspaceId) {
    const key = `workspaces@${workspaceId}`;
    const results = await browser.storage.local.get(key);

    return results[key] || null;
  },

  async storeWorkspaceState(workspaceId, state) {
    const key = `workspaces@${workspaceId}`;
    await browser.storage.local.set({
      [key]: state
    });
  },

  // Read-modify-write of part of a state. `makePatch(state)` returns the fields to change, or null to skip.
  async updateWorkspaceState(workspaceId, makePatch) {
    const state = await WorkspaceStorage.fetchWorkspaceStateIfExists(workspaceId);
    const patch = state && makePatch(state);

    if (patch) {
      await WorkspaceStorage.storeWorkspaceState(workspaceId, Object.assign({}, state, patch));
    }
  },

  async deleteWorkspaceState(workspaceId) {
    const key = `workspaces@${workspaceId}`;
    await browser.storage.local.remove(key);
  },

  // ---- Window -> ordered workspace ids ----

  // Returns undefined when the window has never been assigned workspaces
  async getWindowWorkspaceIds(windowId) {
    const ids = await browser.sessions.getWindowValue(windowId, WorkspaceStorage.WINDOW_WORKSPACES_KEY);

    return Array.isArray(ids) ? ids : undefined;
  },

  async setWindowWorkspaceIds(windowId, workspaceIds) {
    await browser.sessions.setWindowValue(windowId, WorkspaceStorage.WINDOW_WORKSPACES_KEY, workspaceIds);
  },

  async fetchWorkspacesCountForWindow(windowId) {
    const workspaceIds = (await WorkspaceStorage.getWindowWorkspaceIds(windowId)) || [];

    return workspaceIds.length;
  },

  async changeWorkspaceOrder(windowId, orderedWorkspaceIds) {
    await WorkspaceStorage.setWindowWorkspaceIds(windowId, orderedWorkspaceIds);
  },

  async fetchWorkspacesForWindow(windowId) {
    const workspaceIds = (await WorkspaceStorage.getWindowWorkspaceIds(windowId)) || [];
    const workspaces = [];

    for (const workspaceId of new Set(workspaceIds)) {
      const state = await WorkspaceStorage.fetchWorkspaceStateIfExists(workspaceId);
      if (!state) {
        // Skip workspaces whose state is missing instead of failing the whole list
        continue;
      }

      // The window list is the source of truth. A window restored from "Recently Closed Windows" (or after a
      // restart) has a new ID: adopt its workspaces, unless another open window owns them now.
      if (state.windowId != windowId) {
        if (await WorkspaceStorage.isListedByWindow(state.windowId, workspaceId)) {
          continue;
        }
        state.windowId = windowId;
        await WorkspaceStorage.storeWorkspaceState(workspaceId, state);
      }

      workspaces.push(new Workspace(workspaceId, state));
    }

    // Drop duplicates and entries that are missing or owned by another window (their data is untouched)
    const keptIds = workspaces.map(workspace => workspace.id);
    if (keptIds.length != workspaceIds.length) {
      await WorkspaceStorage.setWindowWorkspaceIds(windowId, keptIds);
    }

    return workspaces;
  },

  // Does that window still own the workspace? Only an open window can: Firefox keeps answering
  // windows.get()/getWindowValue() for a window for a while after it is closed.
  async isListedByWindow(windowId, workspaceId) {
    if (windowId === undefined || windowId === null) {
      return false;
    }
    try {
      const openWindows = await browser.windows.getAll();
      if (!openWindows.some(windowInfo => windowInfo.id == windowId)) {
        return false;
      }
      const workspaceIds = await WorkspaceStorage.getWindowWorkspaceIds(windowId);
      return Array.isArray(workspaceIds) && workspaceIds.includes(workspaceId);
    } catch (e) {
      // Window is gone
      return false;
    }
  },

  // Every stored workspace state, as a Map of id -> state
  async fetchAllWorkspaceStates() {
    const everything = await browser.storage.local.get(null);
    const states = new Map();

    for (const key of Object.keys(everything)) {
      if (key.startsWith("workspaces@") && everything[key]) {
        states.set(key.slice("workspaces@".length), everything[key]);
      }
    }
    return states;
  },

  async registerWorkspaceToWindow(windowId, workspaceId) {
    const workspaceIds = (await WorkspaceStorage.getWindowWorkspaceIds(windowId)) || [];

    if (!workspaceIds.includes(workspaceId)) {
      workspaceIds.push(workspaceId);
      await WorkspaceStorage.setWindowWorkspaceIds(windowId, workspaceIds);
    }
  },

  async unregisterWorkspaceToWindow(windowId, workspaceId) {
    const workspaceIds = (await WorkspaceStorage.getWindowWorkspaceIds(windowId)) || [];

    await WorkspaceStorage.setWindowWorkspaceIds(
      windowId,
      workspaceIds.filter(aWorkspaceId => aWorkspaceId != workspaceId)
    );
  },

  async fetchNextWorkspaceId(windowId, referenceWorkspaceId) {
    const workspaceIds = (await WorkspaceStorage.getWindowWorkspaceIds(windowId)) || [];
    const index = workspaceIds.findIndex(aWorkspaceId => aWorkspaceId == referenceWorkspaceId);

    if (index == -1 || workspaceIds.length == 1) {
      throw "There is no other workspace";
    }

    const nextIndex = index < workspaceIds.length - 1 ? index + 1 : index - 1;
    return workspaceIds[nextIndex];
  },

  // ---- Legacy (<= 1.2.0) storage, only used for migration ----

  async fetchLegacyWindowWorkspaceIds(windowId) {
    const key = `windows@${windowId}`;
    const results = await browser.storage.local.get(key);

    return Array.isArray(results[key]) ? results[key] : undefined;
  },

  async removeAllLegacyWindowKeys() {
    const everything = await browser.storage.local.get(null);
    const keys = Object.keys(everything).filter(key => key.startsWith("windows@"));

    await browser.storage.local.remove(keys);
  }

}
