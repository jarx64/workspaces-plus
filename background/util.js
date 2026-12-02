const Util = {

  // First user-perceived character of a string (keeps multi-codepoint emoji such as 🧑‍💻 or flags whole)
  firstGrapheme(text) {
    text = (text || "").trim();
    if (!text) {
      return "";
    }
    if (typeof Intl != "undefined" && Intl.Segmenter) {
      return new Intl.Segmenter(undefined, {granularity: "grapheme"}).segment(text)[Symbol.iterator]().next().value.segment;
    }
    return Array.from(text)[0];
  },

  PLACEHOLDER_PAGE: "pages/unopenable.html",

  // Is the url compatible with the tabs.create API?
  isPermissibleURL(url) {
    const protocol = new URL(url).protocol;
    if (protocol === "about:" || protocol === "chrome:" || protocol === "moz-extension:") {
      return false;
    }

    return true;
  },

  // Addresses that just mean "an empty new tab"
  isBlankURL(url) {
    return !url || ["about:newtab", "about:home", "about:blank", "about:privatebrowsing"].includes(url);
  },

  // Extension page that keeps a tab Firefox won't let us reopen (file:, data:, about:config, ...)
  placeholderURL(url, title) {
    const params = new URLSearchParams({url: url, title: title || url});
    return `${browser.runtime.getURL(Util.PLACEHOLDER_PAGE)}?${params}`;
  },

  // The address worth saving for a tab: unwraps our placeholder page and Reader View
  originalURL(url) {
    if (!url) {
      return url;
    }

    try {
      if (url.startsWith(browser.runtime.getURL(Util.PLACEHOLDER_PAGE))) {
        return new URL(url).searchParams.get("url") || url;
      }
      if (url.startsWith("about:reader?")) {
        return new URLSearchParams(url.slice("about:reader?".length)).get("url") || url;
      }
    } catch (e) {
      // Keep the address as it is
    }

    return url;
  },

  originalTitle(url, title) {
    try {
      if (url && url.startsWith(browser.runtime.getURL(Util.PLACEHOLDER_PAGE))) {
        return new URL(url).searchParams.get("title") || title;
      }
    } catch (e) {
      // Keep the title as it is
    }

    return title;
  },

  // UUIDv4 from https://stackoverflow.com/questions/105034/create-guid-uuid-in-javascript
  generateUUID() {
    return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
      (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
    )
  },

  matchesQuery(subject, query){
    return query.split(" ")
      .filter(token => token)
      .every(token => subject.toLowerCase().indexOf(token.toLowerCase()) != -1);
  },

  flattenArray(arr) {
    return arr.reduce(
      (acc, cur) => acc.concat(cur),
      []
    );
  },

  // From https://gist.github.com/nmsdvid/8807205
  debounce(func, wait, immediate) {
  	var timeout;

    return () => {
  		var context = this;
      var args = arguments;

      clearTimeout(timeout);
      timeout = setTimeout(() => {
  			timeout = null;
  			if (!immediate){
          func.apply(context, args);
        }
  		}, wait);

  		if (immediate && !timeout){
        func.apply(context, args);
      }
  	};
  }
}
