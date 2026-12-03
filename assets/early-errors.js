// Early error catcher: runs before module scripts, catches parse and eval failures. A file, not inline, so the
// site's script rule (assets/_headers) needs no exception for it.
window.__earlyErrors = [];
window.addEventListener('error', function(e) {
  window.__earlyErrors.push(e.message + ' @ ' + (e.filename||'?') + ':' + e.lineno);
  var d = document.getElementById('early-diag');
  if (!d) {
    d = document.createElement('pre');
    d.id = 'early-diag';
    d.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:999999;background:red;color:#fff;font:12px/1.4 monospace;padding:8px;max-height:50vh;overflow-y:auto;white-space:pre-wrap;word-break:break-all;';
    document.body.appendChild(d);
  }
  d.textContent = 'EARLY ERROR:\n' + window.__earlyErrors.join('\n');
});
window.addEventListener('unhandledrejection', function(e) {
  var msg = 'REJECT: ' + (e.reason && e.reason.message ? e.reason.message : e.reason);
  window.__earlyErrors.push(msg);
  var d = document.getElementById('early-diag');
  if (!d) {
    d = document.createElement('pre');
    d.id = 'early-diag';
    d.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:999999;background:red;color:#fff;font:12px/1.4 monospace;padding:8px;max-height:50vh;overflow-y:auto;white-space:pre-wrap;word-break:break-all;';
    document.body.appendChild(d);
  }
  d.textContent = 'EARLY ERROR:\n' + window.__earlyErrors.join('\n');
});
