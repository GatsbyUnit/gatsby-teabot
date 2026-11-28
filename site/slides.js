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

  // the whole file from the bot, in pieces: Uint8Array
  function fetchBytes(o, progress) {
    var parts = [], offset = 0, total = 0;
    var next = function () {
      return post(o.exec, 'api_site_slides', [o.key || '', o.token || '', o.id, offset]).then(function (r) {
        total = r.size;
        if (r.data) {
          var bin = atob(r.data), arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          parts.push(arr);
          offset += arr.length;
          if (progress) progress(offset, total);
        }
        if (r.data && offset < total) return next();
      });
    };
    return next().then(function () {
      var out = new Uint8Array(offset), at = 0;
      parts.forEach(function (p) { out.set(p, at); at += p.length; });
      return out;
    });
  }

  // ---- a zip of several files (stored, not compressed: PDFs hardly shrink), built in the browser ----
  var CRC = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  // files: [{name: 'Research/2026-11-23_Anish.pdf', bytes: Uint8Array}] -> Blob
  function zip(files) {
    var enc = new TextEncoder(), parts = [], central = [], offset = 0;
    var now = new Date();
    var time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    files.forEach(function (f) {
      var name = enc.encode(f.name), crc = crc32(f.bytes), size = f.bytes.length;
      var head = new DataView(new ArrayBuffer(30));
      [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, size, 4], [22, size, 4], [26, name.length, 2], [28, 0, 2]]
        .forEach(function (x) { x[2] === 4 ? head.setUint32(x[0], x[1], true) : head.setUint16(x[0], x[1], true); });
      var dir = new DataView(new ArrayBuffer(46));
      [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, size, 4], [24, size, 4], [28, name.length, 2],
       [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
        .forEach(function (x) { x[2] === 4 ? dir.setUint32(x[0], x[1], true) : dir.setUint16(x[0], x[1], true); });
      parts.push(head, name, f.bytes);
      central.push(dir, name);
      offset += 30 + name.length + size;
    });
    var cdSize = central.reduce(function (n, x) { return n + x.byteLength; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, offset, 4], [20, 0, 2]]
      .forEach(function (x) { x[2] === 4 ? end.setUint32(x[0], x[1], true) : end.setUint16(x[0], x[1], true); });
    return new Blob(parts.concat(central, [end]), { type: 'application/zip' });
  }

  // Downloads several slides as one zip, "<folder>/<file>" inside as on the cluster. o: {exec, key, token, files:
  // [{id, dir, name, size}], name, progress(text)}
  function downloadAll(o) {
    var got = [], i = 0, total = o.files.reduce(function (n, f) { return n + (f.size || 0); }, 0), done = 0;
    var next = function () {
      if (i >= o.files.length) return;
      var f = o.files[i++];
      return fetchBytes({ exec: o.exec, key: o.key, token: o.token, id: f.id }, function (n) {
        if (o.progress) o.progress('Getting ' + i + ' of ' + o.files.length + '… ' + Math.round(100 * (done + n) / Math.max(total, 1)) + '% of ' + size(total));
      }).then(function (bytes) {
        done += bytes.length;
        got.push({ name: (f.dir ? f.dir + '/' : '') + f.name, bytes: bytes });
        return next();
      });
    };
    return next().then(function () {
      var url = URL.createObjectURL(zip(got));
      var a = document.createElement('a');
      a.href = url; a.download = o.name || 'Gatsby talk slides.zip';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60e3);
      if (o.progress) o.progress('Saved ' + got.length + ' PDFs (' + size(done) + ').');
    });
  }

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
    return fetchBytes(o, function (n, total) { say('Getting the slides… ' + Math.round(100 * n / Math.max(total, 1)) + '% of ' + size(total)); }).then(function (bytes) {
      var url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      opened[o.id] = url;
      show(url);
    }, function (err) {
      say('Could not get the slides: ' + err.message);
      throw err;
    });
  }

  window.GatsbySlides = { upload: upload, open: open, downloadAll: downloadAll, zip: zip, size: size };
})();
