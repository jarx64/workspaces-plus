browser.runtime.onMessage.addListener(async (m, sender) => {
  let response;

  // Wait for the startup reconcile/migration before touching workspaces
  await BackgroundLogic.ready;

  switch (m.method) {
    case "claimPageState":
      // Sent by content/pageState.js when a page's DOM is ready
      response = sender.tab ? await PageState.claim(sender.tab) : null;
      break;

    case "getWorkspacesForCurrentWindow":
      const workspaces = await BackgroundLogic.getWorkspacesForCurrentWindow();
      response = await Promise.all(workspaces.map(workspace => workspace.toObject()));
      break;

    case "switchToWorkspace":
      await BackgroundLogic.switchToWorkspace(m.workspaceId);
      break;

    case "createNewWorkspaceAndSwitch":
      await BackgroundLogic.createNewWorkspaceAndSwitch();
      break;

    case "cloneWorkspaceAndSwitch":
      await BackgroundLogic.cloneWorkspaceAndSwitch();
      break;

    case "setWorkspaceEmoji":
      await BackgroundLogic.setWorkspaceEmoji(m.workspaceId, m.emoji);
      break;

    case "renameWorkspace":
      await BackgroundLogic.renameWorkspace(m.workspaceId, m.workspaceName);
      break;

    case "deleteWorkspace":
      await BackgroundLogic.deleteWorkspace(m.workspaceId);
      break;

    case "changeWorkspaceOrder":
      await BackgroundLogic.changeWorkspaceOrder(m.orderedWorkspaceIds);
      break;
  }

  return response;
});
