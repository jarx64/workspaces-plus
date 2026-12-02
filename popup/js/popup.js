const Logic = {

  workspaces: [],

  // Workspace whose toolbar emoji is being chosen in the emoji panel
  emojiWorkspaceId: null,

  EMOJIS: [
    // Work & study
    "💼", "💻", "🖥️", "⌨️", "📱", "🛠️", "⚙️", "🔧",
    "🧪", "🔬", "📈", "📊", "💰", "💳", "🏦", "🛒",
    "📚", "📖", "🎓", "✏️", "✍️", "📝", "📅", "📌",
    "📎", "📁", "🗂️", "📦", "📬", "📰", "🗞️", "🔍",
    // Home & people
    "🏠", "🏡", "🛋️", "🛏️", "🧹", "🧺", "👶", "👪",
    "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍",
    // Hobbies
    "🎮", "🕹️", "🎲", "🧩", "🎵", "🎧", "🎸", "🎹",
    "🎬", "📺", "🎨", "🖌️", "📷", "🎤", "🎭", "🎉",
    // Sport
    "⚽", "🏀", "🏈", "⚾", "🎾", "🏐", "🏓", "🏋️",
    "🚴", "🏃", "🧘", "🏊", "⛷️", "🧗", "🥊", "🏆",
    // Food & drink
    "🍔", "🍕", "🍣", "🍜", "🥗", "🍩", "🍰", "🍎",
    "🥑", "🌮", "🍳", "☕", "🍵", "🍺", "🍷", "🧃",
    // Travel & nature
    "✈️", "🚗", "🚆", "🚀", "🗺️", "🧳", "🏖️", "⛰️",
    "🌍", "🌙", "☀️", "⭐", "🌈", "❄️", "🔥", "⚡",
    "🌱", "🌳", "🌸", "🌻", "🍀", "🌵", "🍁", "🌊",
    // Animals
    "🐱", "🐶", "🦊", "🐻", "🐼", "🐨", "🦁", "🐯",
    "🐸", "🐵", "🐧", "🦉", "🦄", "🐝", "🐢", "🐙",
    // Faces & symbols
    "😀", "😎", "🤓", "🤖", "👻", "👽", "💀", "🧠",
    "💡", "🔒", "🔑", "🛡️", "⚠️", "✅", "❌", "❓",
    "🔴", "🟠", "🟡", "🟢", "🔵", "🟣", "🟤", "⚪"
  ],

  async init() {
    // We need the workspaces for rendering, so wait for this one
    await Logic.fetchWorkspaces();
    await Logic.renderWorkspacesList();
    await Logic.renderWorkspacesEdit();
    await Logic.registerEventListeners();
    Logic.initReorder();
    await Logic.renderPageStateToggle();
  },

  // Optional "all websites" permission that enables saving page state of every tab
  PAGE_STATE_PERMISSION: {origins: ["<all_urls>"]},

  async renderPageStateToggle() {
    const toggle = document.querySelector("#page-state-toggle");
    if (typeof browser == "undefined") {
      toggle.disabled = true;
      return;
    }
    toggle.checked = await browser.permissions.contains(Logic.PAGE_STATE_PERMISSION);
  },

  async togglePageState(toggle) {
    // permissions.request must be the first call in the user's click handler, before any other await
    try {
      if (toggle.checked) {
        toggle.checked = await browser.permissions.request(Logic.PAGE_STATE_PERMISSION);
      } else {
        await browser.permissions.remove(Logic.PAGE_STATE_PERMISSION);
      }
    } catch (e) {
      console.error("Workspaces+: could not change permission", e);
    }
    await Logic.renderPageStateToggle();
  },

  async registerEventListeners() {
    document.addEventListener("click", async e => {
      // Use closest() so clicks on child elements (e.g. the tab count span) still switch
      const switchEl = e.target.closest(".js-switch-workspace");

      if (switchEl) {
        await Logic.callBackground("switchToWorkspace", {
          workspaceId: switchEl.dataset.workspaceId
        });

        // Re-render so the newly active workspace is highlighted
        await Logic.refreshWorkspacesList();

      } else if (e.target.classList.contains("js-new-workspace")) {
        await Logic.callBackground("createNewWorkspaceAndSwitch");
        await Logic.refreshWorkspacesList();

      } else if (e.target.classList.contains("js-clone-workspace")) {
        await Logic.callBackground("cloneWorkspaceAndSwitch");
        await Logic.refreshWorkspacesList();

      } else if (e.target.classList.contains("js-show-panel")) {
        e.preventDefault();
        await Logic.showPanel(e.target.dataset.panel);

      } else if (e.target.closest(".js-pick-emoji")) {
        e.preventDefault();
        Logic.emojiWorkspaceId = e.target.closest(".js-pick-emoji").dataset.workspaceId;
        await Logic.showPanel("emoji-container");

      } else if (e.target.closest(".js-choose-emoji")) {
        await Logic.chooseEmoji(e.target.closest(".js-choose-emoji").dataset.emoji);

      } else if (e.target.classList.contains("js-reset-emoji")) {
        await Logic.chooseEmoji("");

      } else if (e.target.classList.contains("js-delete-workspace")) {
        // Delete element
        const li = e.target.parentNode;
        if (li.parentNode.childNodes.length == 1) {
          // Can't delete the last workspace
          return;
        }

        const workspaceId = li.dataset.workspaceId;
        li.parentNode.removeChild(li);

        // Delete the workspace
        await Logic.callBackground("deleteWorkspace", {
          workspaceId: workspaceId
        });

        await Logic.refreshWorkspacesList();
      }
    });

    document.addEventListener("change", async e => {
      if (e.target.classList.contains("js-page-state-toggle")) {
        await Logic.togglePageState(e.target);

      } else if (e.target.classList.contains("js-edit-workspace-input")) {
        // Re-disable the input
        const name = e.target.value;
        e.target.disabled = true;

        // Save new name
        const workspaceId = e.target.parentNode.dataset.workspaceId;
        await Logic.callBackground("renameWorkspace", {
          workspaceId: workspaceId,
          workspaceName: name
        });

        await Logic.refreshWorkspacesList();
      }
    });

    document.querySelector("#emoji-form").addEventListener("submit", async e => {
      e.preventDefault();
      const emoji = document.querySelector("#emoji-input").value.trim();
      if (emoji) {
        await Logic.chooseEmoji(emoji);
      }
    });

    // This focus is needed to capture key presses without user interaction
    document.querySelector("#keyupTrap").focus();
    document.addEventListener("keyup", async e => {
      const key = e.key;
      var index = parseInt(key);

      // Number keys switch workspaces only from the list panel (not while renaming or in settings)
      const onListPanel = !document.querySelector("#workspace-list-container").classList.contains("hide");

      if (onListPanel && key.length == 1 && !isNaN(index)) {
        if (index == 0) {
          index = 10;
        }

        const el = document.querySelector(`#workspace-list li:nth-child(${index})`);
        if (el) {
          Logic.callBackground("switchToWorkspace", {
            workspaceId: el.dataset.workspaceId
          });

          window.close();
        }
      }

    });
  },

  // Show one panel (workspace list, edit, settings) and refresh what it displays
  async showPanel(panelId) {
    await Logic.fetchWorkspaces();
    if (panelId == "workspace-edit-container") {
      await Logic.renderWorkspacesEdit();
    } else if (panelId == "settings-container") {
      await Logic.renderPageStateToggle();
    } else if (panelId == "emoji-container") {
      Logic.renderEmojiPanel();
    } else {
      await Logic.refreshWorkspacesList();
    }

    document.querySelectorAll(".container").forEach(el => el.classList.toggle("hide", el.id != panelId));

    if (panelId == "emoji-container") {
      Logic.scrollEmojiGrid();
    }

    // Keep number-key switching working on the list panel
    if (panelId == "workspace-list-container") {
      document.querySelector("#keyupTrap").focus();
    }
  },

  renderEmojiPanel() {
    const workspace = Logic.workspaces.find(candidate => candidate.id == Logic.emojiWorkspaceId) || {};
    document.querySelector("#emoji-title").textContent = `Icon for ${workspace.name || "workspace"}`;
    document.querySelector("#emoji-input").value = "";

    const grid = document.querySelector("#emoji-grid");
    grid.replaceChildren(...Logic.EMOJIS.map(emoji => {
      const button = document.createElement("button");
      button.type = "button";
      button.classList.add("emoji-choice", "js-choose-emoji");
      button.classList.toggle("selected", emoji == workspace.emoji);
      button.dataset.emoji = emoji;
      button.textContent = emoji;
      return button;
    }));
  },

  // Start at the top, or at the current choice. Only works once the panel is visible.
  scrollEmojiGrid() {
    const grid = document.querySelector("#emoji-grid");
    const selected = grid.querySelector(".selected");
    grid.scrollTop = selected ? selected.offsetTop - grid.offsetTop - (grid.clientHeight - selected.offsetHeight) / 2 : 0;
  },

  // Save the emoji (empty: extension logo) for the workspace being edited and go back to the edit panel
  async chooseEmoji(emoji) {
    await Logic.callBackground("setWorkspaceEmoji", {
      workspaceId: Logic.emojiWorkspaceId,
      emoji: emoji
    });
    await Logic.showPanel("workspace-edit-container");
  },

  // Re-fetch workspaces from the background and re-render the list panel
  async refreshWorkspacesList() {
    await Logic.fetchWorkspaces();
    await Logic.renderWorkspacesList();
  },

  async fetchWorkspaces() {
    this.workspaces = await Logic.callBackground("getWorkspacesForCurrentWindow");
  },

  async renderWorkspacesList() {
    const fragment = document.createDocumentFragment();

    this.workspaces.forEach(workspace => {
      const li = document.createElement("li");
      li.classList.add("workspace-list-entry", "js-switch-workspace");
      if (workspace.active) {
        li.classList.add("active");
      }
      if (workspace.emoji) {
        const emoji = document.createElement("span");
        emoji.classList.add("ws-emoji");
        emoji.textContent = workspace.emoji;
        li.appendChild(emoji);
      }
      li.appendChild(document.createTextNode(workspace.name));
      li.dataset.workspaceId = workspace.id;

      const span = document.createElement("span");
      span.classList.add("tabs-qty");
      span.textContent = workspace.tabCount;
      li.appendChild(span);

      fragment.appendChild(li);
    });

    const list = document.querySelector("#workspace-list");
    list.innerHTML = '';
    list.appendChild(fragment);
  },

  async renderWorkspacesEdit() {
    const fragment = document.createDocumentFragment();

    this.workspaces.forEach(workspace => {
      const li = document.createElement("li");
      li.classList.add("workspace-edit-entry");
      li.dataset.workspaceId = workspace.id;

      const emojiBtn = document.createElement("a");
      emojiBtn.href = "#";
      emojiBtn.classList.add("emoji-button", "js-pick-emoji");
      emojiBtn.classList.toggle("empty", !workspace.emoji);
      emojiBtn.dataset.workspaceId = workspace.id;
      emojiBtn.title = "Choose toolbar emoji";
      emojiBtn.textContent = workspace.emoji || "🙂";
      li.appendChild(emojiBtn);

      const input = document.createElement("input");
      input.classList.add("js-edit-workspace-input");
      input.type = "text";
      input.value = workspace.name;
      // input.disabled = true;
      li.appendChild(input);

      // const renameBtn = document.createElement("a");
      // renameBtn.classList.add("edit-button", "edit-button-rename", "js-edit-workspace");
      // renameBtn.href = "#";
      // li.appendChild(renameBtn);

      const deleteBtn = document.createElement("a");
      deleteBtn.classList.add("edit-button", "edit-button-delete", "js-delete-workspace");
      deleteBtn.href = "#";
      li.appendChild(deleteBtn);

      fragment.appendChild(li);
    });

    const list = document.querySelector("#workspace-edit");
    list.innerHTML = '';
    list.appendChild(fragment);
  },

  async callBackground(method, args) {
    const message = Object.assign({}, {method}, args);

    if (typeof browser != "undefined") {
      return await browser.runtime.sendMessage(message);
    } else {
      return BackgroundMock.sendMessage(message);
    }
  },

  // Reorder workspaces by dragging them in the list.
  // Uses pointer events instead of HTML drag and drop: a native drag session makes the toolbar popup close when the
  // mouse is released on some systems (e.g. Linux on Wayland).
  initReorder() {
    const list = document.querySelector("#workspace-list");
    const DRAG_THRESHOLD_PX = 5;
    let drag = null;
    let suppressClick = false;

    const workspaceIds = () => [...list.querySelectorAll(".workspace-list-entry")].map(item => item.dataset.workspaceId);

    // Keep the dragged entry under the pointer, wherever it currently sits in the list
    const followPointer = y => {
      drag.item.style.transform = "";
      const naturalTop = drag.item.getBoundingClientRect().top;
      drag.item.style.transform = `translateY(${y - drag.grabOffset - naturalTop}px)`;
    };

    const finish = async cancelled => {
      const {item, pointerId, moved, startOrder} = drag;
      drag = null;
      if (list.hasPointerCapture(pointerId)) {
        list.releasePointerCapture(pointerId);
      }
      if (!moved) {
        return;
      }

      item.classList.remove("dragging");
      item.style.transform = "";
      list.classList.remove("reordering");

      // The click that follows this pointerup must not switch workspace
      suppressClick = true;
      setTimeout(() => suppressClick = false, 0);

      if (cancelled) {
        await Logic.renderWorkspacesList();
        return;
      }

      const orderedWorkspaceIds = workspaceIds();
      if (orderedWorkspaceIds.join() != startOrder.join()) {
        await Logic.callBackground("changeWorkspaceOrder", {orderedWorkspaceIds});
        await Logic.fetchWorkspaces();
      }
    };

    list.addEventListener("pointerdown", e => {
      const item = e.target.closest(".workspace-list-entry");
      if (!item || e.button != 0 || drag) {
        return;
      }
      drag = {
        item,
        pointerId: e.pointerId,
        startY: e.clientY,
        grabOffset: e.clientY - item.getBoundingClientRect().top,
        moved: false,
        startOrder: workspaceIds()
      };
    });

    list.addEventListener("pointermove", e => {
      if (!drag || e.pointerId != drag.pointerId) {
        return;
      }

      if (!drag.moved) {
        if (Math.abs(e.clientY - drag.startY) < DRAG_THRESHOLD_PX) {
          return;
        }
        drag.moved = true;
        // Captured by the list (not the entry, which is moved around in the DOM), so the drag goes on outside it
        list.setPointerCapture(e.pointerId);
        drag.item.classList.add("dragging");
        list.classList.add("reordering");
      }

      // Move the entry before the first other entry whose middle is below the pointer
      const next = [...list.querySelectorAll(".workspace-list-entry:not(.dragging)")].find(sibling => {
        const rect = sibling.getBoundingClientRect();
        return e.clientY < rect.top + rect.height / 2;
      }) || null;
      if (drag.item.nextElementSibling !== next) {
        list.insertBefore(drag.item, next);
      }

      followPointer(e.clientY);
    });

    list.addEventListener("pointerup", e => {
      if (drag && e.pointerId == drag.pointerId) {
        finish(false);
      }
    });
    list.addEventListener("pointercancel", e => {
      if (drag && e.pointerId == drag.pointerId) {
        finish(true);
      }
    });

    document.addEventListener("click", e => {
      if (suppressClick) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);
  }
}

Logic.init();
