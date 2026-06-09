// Runs in the PAGE context (not the isolated content-script world) so it can watch
// the React app's own fetch/XHR calls and grab the WAV file URL when Suno prepares it.
(function () {
  function emit(url) {
    try { window.postMessage({ __sbr: true, url: String(url) }, "*"); } catch (e) {}
  }
  const WAV = /https?:\/\/[^"'\\\s)]+\.wav[^"'\\\s)]*/i;
  function scan(text) { const m = text && text.match(WAV); if (m) emit(m[0]); }

  // fetch
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (...args) {
      return origFetch.apply(this, args).then((res) => {
        try {
          if (res && typeof res.url === "string" && /\.wav/i.test(res.url)) emit(res.url);
          const ct = (res.headers && res.headers.get && res.headers.get("content-type")) || "";
          if (/json|text/i.test(ct)) res.clone().text().then(scan).catch(() => {});
        } catch (e) {}
        return res;
      });
    };
  }

  // XHR
  const oOpen = XMLHttpRequest.prototype.open;
  const oSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__sbrUrl = u; return oOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener("load", function () {
      try {
        if (typeof this.__sbrUrl === "string" && /\.wav/i.test(this.__sbrUrl)) emit(this.__sbrUrl);
        if (this.responseType === "" || this.responseType === "text") scan(this.responseText);
      } catch (e) {}
    });
    return oSend.apply(this, arguments);
  };
})();
