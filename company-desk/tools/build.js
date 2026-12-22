// Builds the copy-and-install page from src/. Usage: node tools/build.js
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, '..', 'gk-company-desk.user.js'), 'utf8');
const version = (src.match(/@version\s+(\S+)/) || [])[1];
if (!version) throw Error('No @version in userscript header');
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Grassy Knoll · Company Desk ${version}</title><style>html{color-scheme:dark;background:#101c20;color:#eaf5ed;font:17px/1.5 system-ui}main{max-width:820px;margin:3vh auto;padding:15px}small{color:#c9b288;letter-spacing:2px}h1{margin:3px 0}button{padding:12px 20px;background:#edcd92;color:#112126;border-radius:7px;border:0;font-weight:bold}textarea{box-sizing:border-box;width:100%;height:48vh;margin:10px 0;padding:10px;font:12px/1.4 monospace;white-space:pre;color:#e8f3eb;background:#14282c;border:1px solid #466267}.status{min-height:1.5em}li{margin:4px 0}</style><main><small>GRASSY KNOLL  /  FACTION EDITION</small><h1>Company Desk ${version}</h1>
<p><b>Updating from 4.0.0:</b> first open the desk and use Trains → History and private exports → <i>Back up train ledger</i>. Then replace the script text in your existing <i>Grassy Knoll Company Desk</i> entry and reload. Your ledger and closed reports are stored by this browser, not inside the script, so they carry over.</p>
<p><b>New install:</b> copy the complete script into a <b>new</b> Torn PDA entry, set injection to END, save, and reload. Do not overwrite your personal Candle Director. To bring in an existing ledger, back it up first, then restore it after director verification.</p>
<button id="copy">Copy complete userscript</button><p id="msg" class="status" role="status"></p><textarea id="src" readonly spellcheck="false" aria-label="Complete userscript">${esc(src)}</textarea><script>document.getElementById('copy').onclick=async()=>{const t=document.getElementById('src'),msg=document.getElementById('msg');try{await navigator.clipboard.writeText(t.value);msg.textContent='Copied. Paste into your userscript entry.';}catch(e){t.focus();t.select();t.setSelectionRange(0,t.value.length);try{msg.textContent=document.execCommand('copy')?'Copied.':'Selected. Use your device Copy command.';}catch{msg.textContent='Selected. Use your device Copy command.';}}};</script></main></html>`;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
const out = path.join(root, 'dist', `gk-company-desk-${version}.html`);
fs.writeFileSync(out, html);
fs.copyFileSync(path.join(root, '..', 'gk-company-desk.user.js'), path.join(root, 'dist', `gk-company-desk-${version}.user.js`));
console.log('Built', path.relative(root, out));
