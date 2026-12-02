// Only used when the user grants the optional "all websites" permission (popup → Edit workspaces).
// Then it is registered to run in every page at DOM-ready (background/pageState.js) to restore the state of tabs
// reopened by a workspace switch, and injected on demand to capture state before a tab is closed.
// Captures the UI state a page can't get back from its URL alone and puts it back after the tab is recreated:
// window and inner scroll positions, form input, editable text, expanded <details>, media position and focus.
(() => {
  if (window.WorkspacesPageState) {
    return;
  }

  const MAX_ITEMS = 300;          // per kind of state
  const MAX_VALUE_LENGTH = 100000;
  const RETRY_INTERVAL_MS = 250;
  const MAX_ATTEMPTS = 40;        // ~10s for late-rendered content

  // Never store secrets or values that are useless to restore
  const SKIPPED_INPUT_TYPES = new Set(["password", "hidden", "file", "submit", "button", "reset", "image"]);
  const isSensitive = el => /^(cc-|one-time-code|current-password|new-password)/.test((el.getAttribute("autocomplete") || "").trim());

  // ---- Selectors ----

  function selectorFor(el) {
    const uniqueId = node => node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1;

    const parts = [];
    let node = el;
    while (node && node.nodeType === Node.ELEMENT_NODE && node !== document.documentElement) {
      if (uniqueId(node)) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }

      let index = 1;
      let sibling = node;
      while ((sibling = sibling.previousElementSibling)) {
        if (sibling.localName === node.localName) {
          index++;
        }
      }
      parts.unshift(`${node.localName}:nth-of-type(${index})`);
      node = node.parentElement;
    }

    return parts.join(" > ");
  }

  function find(selector) {
    try {
      return document.querySelector(selector);
    } catch (e) {
      return undefined; // invalid selector: never going to match
    }
  }

  // ---- Capture ----

  function captureField(el) {
    if (el.disabled || isSensitive(el)) {
      return null;
    }

    if (el.localName === "input") {
      const type = (el.type || "text").toLowerCase();
      if (SKIPPED_INPUT_TYPES.has(type)) {
        return null;
      }

      if (type === "checkbox" || type === "radio") {
        return el.checked === el.defaultChecked ? null : {selector: selectorFor(el), checked: el.checked};
      }

      return el.value === el.defaultValue ? null : {selector: selectorFor(el), value: el.value.slice(0, MAX_VALUE_LENGTH)};
    }

    if (el.localName === "textarea") {
      return el.value === el.defaultValue ? null : {selector: selectorFor(el), value: el.value.slice(0, MAX_VALUE_LENGTH)};
    }

    if (el.localName === "select") {
      const options = [...el.options];
      if (options.every(option => option.selected === option.defaultSelected)) {
        return null;
      }
      return {
        selector: selectorFor(el),
        selected: options.map((option, i) => option.selected ? i : -1).filter(i => i >= 0)
      };
    }

    return null;
  }

  function captureFields() {
    const fields = [];
    for (const el of document.querySelectorAll("input, textarea, select")) {
      const field = captureField(el);
      if (field) {
        fields.push(field);
        if (fields.length >= MAX_ITEMS) {
          break;
        }
      }
    }
    return fields;
  }

  // Elements scrolled inside the page (chat panes, sidebars, app layouts that don't scroll the window)
  function captureScrollAreas() {
    const scrollAreas = [];
    const root = document.scrollingElement || document.documentElement;

    for (const el of document.body ? document.body.querySelectorAll("*") : []) {
      if (el === root || (el.scrollTop === 0 && el.scrollLeft === 0)) {
        continue;
      }
      scrollAreas.push({selector: selectorFor(el), top: Math.round(el.scrollTop), left: Math.round(el.scrollLeft)});
      if (scrollAreas.length >= MAX_ITEMS) {
        break;
      }
    }
    return scrollAreas;
  }

  // Top-level editable regions (simple rich-text boxes); nested editables are covered by their root
  function captureEditables() {
    const editables = [];
    for (const el of document.querySelectorAll("[contenteditable]")) {
      if (!el.isContentEditable || (el.parentElement && el.parentElement.isContentEditable)) {
        continue;
      }
      const html = el.innerHTML;
      if (!el.textContent.trim() || html.length > MAX_VALUE_LENGTH) {
        continue;
      }
      editables.push({selector: selectorFor(el), html: html});
      if (editables.length >= MAX_ITEMS) {
        break;
      }
    }
    return editables;
  }

  function captureDetails() {
    return [...document.querySelectorAll("details")]
      .slice(0, MAX_ITEMS)
      .map(el => ({selector: selectorFor(el), open: el.open}));
  }

  function captureMedia() {
    return [...document.querySelectorAll("video, audio")]
      .filter(el => el.currentTime > 0 && isFinite(el.duration))
      .slice(0, MAX_ITEMS)
      .map(el => ({selector: selectorFor(el), time: el.currentTime}));
  }

  function captureFocus() {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement || isSensitive(el)) {
      return null;
    }
    if (el.localName === "input" && SKIPPED_INPUT_TYPES.has((el.type || "").toLowerCase())) {
      return null;
    }

    const focus = {selector: selectorFor(el)};
    try {
      if (typeof el.selectionStart === "number") {
        focus.start = el.selectionStart;
        focus.end = el.selectionEnd;
      }
    } catch (e) {
      // Input types without a text selection (e.g. number, email)
    }
    return focus;
  }

  function capture() {
    return {
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      fields: captureFields(),
      scrollAreas: captureScrollAreas(),
      editables: captureEditables(),
      details: captureDetails(),
      media: captureMedia(),
      focus: captureFocus()
    };
  }

  // ---- Restore ----

  // Let the page's own scripts (frameworks, autosave) see the change
  function notify(el) {
    el.dispatchEvent(new Event("input", {bubbles: true}));
    el.dispatchEvent(new Event("change", {bubbles: true}));
  }

  // Each apply function returns true when it is done with the item (applied, or can never apply)
  function applyField(field) {
    const el = find(field.selector);
    if (el === undefined) return true;
    if (!el) return false;

    if ("checked" in field) {
      el.checked = field.checked;
    } else if ("selected" in field) {
      [...el.options].forEach((option, i) => option.selected = field.selected.includes(i));
    } else {
      el.value = field.value;
    }
    notify(el);
    return true;
  }

  function applyEditable(editable) {
    const el = find(editable.selector);
    if (el === undefined) return true;
    if (!el || !el.isContentEditable) return false;

    el.replaceChildren(...parseInertHTML(editable.html));
    el.dispatchEvent(new Event("input", {bubbles: true}));
    return true;
  }

  // Parse saved editor HTML without running anything: drop active elements, event handlers and javascript: URLs
  function parseInertHTML(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");

    doc.body.querySelectorAll("script, iframe, object, embed, link, meta, style, base, form").forEach(node => node.remove());
    for (const node of doc.body.querySelectorAll("*")) {
      for (const attribute of [...node.attributes]) {
        const name = attribute.name.toLowerCase();
        const isScriptURL = /^\s*javascript:/i.test(attribute.value);
        if (name.startsWith("on") || ((name === "href" || name === "src" || name === "action" || name === "formaction") && isScriptURL)) {
          node.removeAttribute(attribute.name);
        }
      }
    }

    return [...doc.body.childNodes];
  }

  function applyDetails(details) {
    const el = find(details.selector);
    if (el === undefined) return true;
    if (!el) return false;

    el.open = details.open;
    return true;
  }

  function applyMedia(media) {
    const el = find(media.selector);
    if (el === undefined) return true;
    if (!el) return false;

    const seek = () => {
      try {
        el.currentTime = media.time;
      } catch (e) {
        // Not seekable
      }
    };
    if (el.readyState >= 1) {
      seek();
    } else {
      el.addEventListener("loadedmetadata", seek, {once: true});
    }
    return true;
  }

  function scrollMatches(el, top, left) {
    return Math.abs(el.scrollTop - top) < 2 && Math.abs(el.scrollLeft - left) < 2;
  }

  function applyScrollArea(area) {
    const el = find(area.selector);
    if (el === undefined) return true;
    if (!el) return false;

    el.scrollTop = area.top;
    el.scrollLeft = area.left;
    return scrollMatches(el, area.top, area.left); // content may still be loading: keep trying
  }

  function applyFocus(focus) {
    const el = find(focus.selector);
    if (el === undefined) return true;
    if (!el) return false;

    el.focus({preventScroll: true});
    if (typeof focus.start === "number") {
      try {
        el.setSelectionRange(focus.start, focus.end);
      } catch (e) {
        // Input types without a text selection
      }
    }
    return true;
  }

  function restore(state) {
    let pending = {
      fields: (state.fields || []).slice(),
      editables: (state.editables || []).slice(),
      details: (state.details || []).slice(),
      media: (state.media || []).slice(),
      scrollAreas: (state.scrollAreas || []).slice(),
      focus: state.focus ? [state.focus] : []
    };
    let windowScrollDone = !state.scrollX && !state.scrollY;
    let attempts = 0;

    // Stop fighting the user once they start scrolling or interacting themselves
    let userInteracted = false;
    ["wheel", "touchstart", "keydown", "mousedown"].forEach(type =>
      window.addEventListener(type, () => userInteracted = true, {once: true, passive: true, capture: true})
    );

    const attempt = () => {
      // Content first: it changes the page height that the scroll positions depend on
      pending.fields = pending.fields.filter(item => !applyField(item));
      pending.editables = pending.editables.filter(item => !applyEditable(item));
      pending.details = pending.details.filter(item => !applyDetails(item));
      pending.media = pending.media.filter(item => !applyMedia(item));

      if (!userInteracted) {
        pending.scrollAreas = pending.scrollAreas.filter(item => !applyScrollArea(item));

        if (!windowScrollDone) {
          window.scrollTo(state.scrollX || 0, state.scrollY || 0);
          windowScrollDone = Math.abs(window.scrollX - (state.scrollX || 0)) < 2 && Math.abs(window.scrollY - (state.scrollY || 0)) < 2;
        }

        pending.focus = pending.focus.filter(item => !applyFocus(item));
      }

      const remaining = Object.values(pending).some(list => list.length > 0) || !windowScrollDone;
      if (remaining && !userInteracted && ++attempts < MAX_ATTEMPTS) {
        setTimeout(attempt, RETRY_INTERVAL_MS);
      }
    };

    attempt();
  }

  // Ask the background whether this tab was recreated by a workspace switch, and restore its state if so.
  // The background hands the state out only once.
  async function claimAndRestore() {
    try {
      const state = await browser.runtime.sendMessage({method: "claimPageState"});
      if (state) {
        restore(state);
      }
    } catch (e) {
      // Extension reloading or unavailable
    }
  }

  window.WorkspacesPageState = {capture, restore, claimAndRestore};

  // Runs as soon as the DOM is ready, even if slow subresources keep the page "loading"
  claimAndRestore();
})();
