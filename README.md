<p align="center">
    <img width="128" src="https://raw.githubusercontent.com/jahangir1x/workspaces-plus/master/icons/container-site.svg" />
</p>

<h1 align="center">Workspaces+</h1>
<h3 align="center">Organize tabs into workspaces in Firefox.</h3>

<p align="center"><i>(This extension development was inspired by <a href="https://addons.mozilla.org/en-US/firefox/addon/tab-workspaces/">Tab Workspaces</a> made by <a href="https://github.com/fonse">@fonse</a>.)</i></p>

<div align="center">
  <video src="https://github.com/user-attachments/assets/cc8c078c-6d2a-4087-862e-f76e06871a09" />
</div>

<a href="#Features"><h2>Installation 🔗</h2></a>
<b><a href="https://addons.mozilla.org/en-US/firefox/addon/workspacesplus/">click here</a> to download and install Workspaces+.</b>

<a href="#Features"><h2>Features (from Tab Workspaces) 🔗</h2></a>
 - Each tab belongs to a workspace. New tabs are automatically added to the current workspace.
 - Switch between workspaces from the toolbar icon to keep your tabs organized.
 - Tabs in other workspaces are safely hidden away.
 - Pinned tabs are visible from all workspaces.
 - If you have multiple windows open, each one has its own set of workspaces.
 - Send a specific tab to another workspace from the right-click menu.
 - Press Ctrl+E to open the list of workspaces, then press 1-9 to switch between using keyboard shortcuts.
 - Search through your tabs in the address bar. Type "ws [text]" to begin searching. Choose a result to switch to that tab.

<a href="#Features"><h2>Extra Features 🔗</h2></a>
 - Clone workspace.
 - Current workspace indicator.
 - Give each workspace its own emoji (in *Edit workspaces*): the toolbar button shows the active workspace's emoji.
 - Dark theme.
 - Consistent and non-closing UI.
 - Page state comes back when you switch workspaces. Tabs are reopened through Firefox's own "recently closed tabs" with their back/forward history, scroll position and form input. Firefox only keeps about 25 closed tabs per window, so older tabs reopen at their saved address.
 - Optional: turn on **Save page state of every tab** in *Settings* (the ⚙ button in the popup) to also save scroll position (including scrollable panels), form input, editable text, open sections, video/audio position and the focused field for every tab. State that a web app keeps only in memory can't be saved.
 - Workspaces survive a browser restart (with Firefox's "Open previous windows and tabs" enabled).
 - Your tabs are never thrown away. Workspaces from a window that was closed or not restored come back as "(recovered)" workspaces the next time Firefox starts. That includes workspaces saved by older versions that were lost after a restart. Tabs Firefox won't let extensions reopen (such as `file:` or `about:config`) open as a page that shows their address.

> **Note:** The optional setting asks for the "Access your data for all websites" permission when you turn it on, and gives it up when you turn it off. Saved state stays in your browser's local extension storage. Passwords, payment card fields and one-time codes are never saved. Firefox doesn't let extensions read `about:` pages or addons.mozilla.org, so only those tabs' URLs are saved.

<a href="#TODO"><h2>TODO 🔗</h2></a>
- [x] Workspace indicator based on workspace name.
- [x] Dark theme.
- [x] Instant UI feedback.
- [x] Clone workspace feature.
- [x] workspace arrangement feature.
- [x] Custom emoji for each workspace.
- [ ] Manage multiple windows with single workspace.
- [%] Remember tab states
- [ ] Migrate to indexedDB.

<a href="#Features"><h2>Acknowledgements 🔗</h2></a>
Special thanks to [@fonse](https://github.com/fonse) for the amazing extension!
