// Talk slides in the browser, for the tea page and the Gatsby Rotas site (apps-script/automation/Slides.js):
// uploading a PDF to the tea bot in pieces (any size; nobody needs a Google account), and opening one. The files are
// the bot's: it hands them only to the site's signed-in visitors, so they come through it too, in pieces, and open as
// a local copy in a new tab.
(function () {
  'use strict';

  function post(exec, fn, args) {
    return fetch(exec, { method: 'POST', body: JSON.stringify({ fn: fn, args: args }), credentials: 'omit', redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res.ok) throw new Error(String(res.error || 'Something went wrong.').replace(/^(Exception|Error): /, ''));
        return res.result;
      });
  }

  function base64(buffer) {
    var bytes = new Uint8Array(buffer), out = '';
    for (var i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
  }

  function size(n) {
    return n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  // file: a File from <input type=file>; progress(0..1). Resolves with the bot's answer to the last piece
  // ({done, id, name, message}).
  function upload(o) {
    var file = o.file;
    if (!file) return Promise.reject(new Error('Please pick a file.'));
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return Promise.reject(new Error('Please pick a PDF (PowerPoint, Keynote, Google Slides: File → Export / Download → PDF).'));
    if (o.progress) o.progress(0);
    return post(o.exec, 'api_slides_start', [o.token, o.slot, file.size]).then(function (start) {
      var offset = 0;
      var next = function (last) {
        if (offset >= file.size) return last;
        var piece = file.slice(offset, offset + start.chunk);
        return piece.arrayBuffer().then(function (buf) {
          var send = function () { return post(o.exec, 'api_slides_chunk', [o.token, start.code, offset, base64(buf)]); };
          // a piece that never got an answer is sent once more (the bot takes a piece it already has in its stride)
          return send().catch(function (err) { if (err instanceof TypeError) return send(); throw err; });
        }).then(function (res) {
          offset += piece.size;
          if (o.progress) o.progress(offset / file.size);
          return next(res);
        });
      };
      return next(null);
    });
  }

  var opened = {};

  // Opens slides {id, name} in a new tab: the tab opens at once (so no pop-up blocker stops it) and shows how far
  // the download is; then the PDF.
  function open(o) {
    var win = window.open('', '_blank');
    var say = function (text) {
      if (!win || win.closed) return;
      win.document.title = o.name || 'Slides';
      win.document.body.style.cssText = 'font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem;color:#4a4843';
      win.document.body.textContent = text;
    };
    say('Getting the slides…');
    var show = function (url) {
      if (win && !win.closed) win.location.href = url;
      else { var a = document.createElement('a'); a.href = url; a.download = o.name || 'slides.pdf'; document.body.appendChild(a); a.click(); a.remove(); }
    };
    if (opened[o.id]) { show(opened[o.id]); return Promise.resolve(); }
    var parts = [], offset = 0, total = 0;
    var next = function () {
      return post(o.exec, 'api_site_slides', [o.key || '', o.token || '', o.id, offset]).then(function (r) {
        total = r.size;
        if (r.data) {
          var bin = atob(r.data), arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          parts.push(arr);
          offset += arr.length;
          say('Getting the slides… ' + Math.round(100 * offset / Math.max(total, 1)) + '% of ' + size(total));
        }
        if (r.data && offset < total) return next();
      });
    };
    return next().then(function () {
      var url = URL.createObjectURL(new Blob(parts, { type: 'application/pdf' }));
      opened[o.id] = url;
      show(url);
    }, function (err) {
      say('Could not get the slides: ' + err.message);
      throw err;
    });
  }

  window.GatsbySlides = { upload: upload, open: open, size: size };
})();
