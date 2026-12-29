'use strict';
const API = 'https://generativelanguage.googleapis.com/v1beta/';
const DEFAULT_MODEL = 'gemini-3.8-flash';
const FALLBACK = [DEFAULT_MODEL, 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-argon'];
const MAX_FILES = 14 * 1024 * 1024; // inline requests are capped at about 20 MB once encoded
const $ = id => document.getElementById(id);

/* ---------- storage ---------- */
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('castor.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('castor.' + k, JSON.stringify(v)); return true; } catch { return false; } }
};
let apiKey = store.get('key', '') || sessionStorage.getItem('castor.key') || '';
let chats = store.get('chats', []);
let system = store.get('system', '');
let model = store.get('model', DEFAULT_MODEL);
let speed = store.get('speed', 'fast');
let current = null;  // open chat, or null for a blank one
let pending = [];    // files waiting to be sent
let job = null;      // the reply being streamed: {chat, msg, ctrl}

function saveChats() {
  // File contents stay in memory only, since browser storage is too small for them.
  const slim = chats.map(c => ({ ...c, msgs: c.msgs.map(m => ({ ...m, files: m.files?.map(f => ({ name: f.name })) })) }));
  if (!store.set('chats', slim)) say('Browser storage is full. Delete old chats to keep saving new ones.');
}
const say = t => { $('status').textContent = t; };

/* ---------- markdown (everything is escaped before any tag is added) ---------- */
const esc = s => s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

function markdown(src) {
  const kept = [];
  const keep = html => '\u0001' + (kept.push(html) - 1) + '\u0002';
  const math = (tex, block) => {
    if (!window.katex) return keep('<code>' + esc(tex) + '</code>');
    return keep(katex.renderToString(tex, { displayMode: block, throwOnError: false }));
  };
  src = src.replace(/[\u0001\u0002]/g, '').replace(/\r\n/g, '\n')
    .replace(/^([ \t]*)(```+|~~~+)[ \t]*([^\n`]*)\n([\s\S]*?)(?:^[ \t]*\2[ \t]*$|$(?![\s\S]))/gm, (_, pad, f, lang, code) => {
      const body = pad ? code.split('\n').map(l => l.startsWith(pad) ? l.slice(pad.length) : l).join('\n') : code;
      return pad + keep('<div class="code"><div><span>' + esc(lang.trim() || 'text') + '</span><button type="button" class="quiet copy">Copy</button></div><pre><code>' + esc(body.replace(/\n$/, '')) + '</code></pre></div>') + '\n';
    })
    .replace(/(`+)([^\n]+?)\1(?!`)/g, (_, t, c) => keep('<code>' + esc(c.trim()) + '</code>'))
    .replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_, a, b) => math(a ?? b, true))
    .replace(/\\\((.+?)\\\)|(?<![\\$\w])\$(?![\s$])([^$\n]*[^\s$\\])\$(?![\d$])/g, (_, a, b) => math(a ?? b, false));

  const inline = s => esc(s)
    .replace(/\[([^\]]+)\]\((https?:[^\s)]+)\)/g, (_, t, u) => keep('<a href="' + u + '" target="_blank" rel="noopener noreferrer">') + t + keep('</a>'))
    .replace(/\*\*(?=\S)(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![\w*])\*(?=[^\s*])(.+?)\*(?![\w*])/g, '<em>$1</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>');

  const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const cells = r => r.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => inline(c.trim().replace(/\\\|/g, '|')));

  function list(rows) {
    const base = rows[0].match(ITEM)[1].length, items = [];
    for (const r of rows) {
      const m = r.match(ITEM);
      if (m && m[1].length <= base + 1) items.push([m[3]]);
      else items.at(-1).push(r);
    }
    const first = rows[0].match(ITEM)[2], ordered = /\d/.test(first), tag = ordered ? 'ol' : 'ul';
    return '<' + tag + (ordered ? ' start="' + parseInt(first) + '"' : '') + '>' + items.map(it => {
      const rest = it.slice(1), cut = Math.min(...rest.filter(r => r.trim()).map(r => r.match(/^\s*/)[0].length));
      return '<li>' + inline(it[0]) + (rest.some(r => r.trim()) ? blocks(rest.map(r => r.slice(cut))) : '') + '</li>';
    }).join('') + '</' + tag + '>';
  }

  function blocks(lines) {
    let out = '', i = 0;
    while (i < lines.length) {
      const l = lines[i]; let m;
      if (!l.trim()) { i++; continue; }
      if (m = l.match(/^\s*(#{1,6})\s+(.*?)\s*#*$/)) { const h = Math.min(m[1].length + 2, 5); out += `<h${h}>${inline(m[2])}</h${h}>`; i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out += '<hr>'; i++; continue; }
      if (/^\s*>/.test(l)) {
        const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*> ?/, ''));
        out += '<blockquote>' + blocks(q) + '</blockquote>'; continue;
      }
      if (l.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] || '') && lines[i + 1].includes('|')) {
        let t = '<div class="scrollx"><table><thead><tr>' + cells(l).map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>';
        for (i += 2; i < lines.length && lines[i].includes('|'); i++) t += '<tr>' + cells(lines[i]).map(c => '<td>' + c + '</td>').join('') + '</tr>';
        out += t + '</tbody></table></div>'; continue;
      }
      if (m = l.match(ITEM)) {
        const rows = [], pad = m[1].length, kind = /\d/.test(m[2]);
        while (i < lines.length) {
          const r = lines[i], x = r.match(ITEM);
          if (!r.trim()) { const n = lines[i + 1] || ''; if (!ITEM.test(n) && !/^\s{2,}\S/.test(n)) break; }
          else if (x ? (x[1].length <= pad + 1 && /\d/.test(x[2]) !== kind) : r.match(/^\s*/)[0].length <= pad) break;
          rows.push(r); i++;
        }
        out += list(rows); continue;
      }
      if (/^\s*\u0001\d+\u0002\s*$/.test(l) && kept[+l.match(/\d+/)[0]].startsWith('<div')) { out += l.trim(); i++; continue; }
      const p = [l]; i++;
      while (i < lines.length && lines[i].trim() && !ITEM.test(lines[i]) && !/^\s*(#{1,6}\s|>|\u0001\d+\u0002\s*$)/.test(lines[i])) p.push(lines[i++]);
      out += '<p>' + p.map(inline).join('<br>') + '</p>';
    }
    return out;
  }
  let html = blocks(src.split('\n'));
  while (/\u0001\d+\u0002/.test(html)) html = html.replace(/\u0001(\d+)\u0002/g, (_, n) => kept[n]);
  return html;
}

/* ---------- drawing ---------- */
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function btn(text, cls, fn) { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b; }

function drawChats() {
  $('chats').replaceChildren(...chats.map(c => {
    const li = el('li', c === current ? 'on' : '');
    const open = btn(c.title, 'open', () => openChat(c));
    if (c === current) open.setAttribute('aria-current', 'true');
    const del = btn('×', 'del', () => removeChat(c));
    del.setAttribute('aria-label', 'Delete chat: ' + c.title);
    li.append(open, del); return li;
  }));
}

function fillMessage(node, m) {
  const busy = job?.msg === m;
  node.className = 'msg ' + m.role + (busy ? ' busy' : '');
  const body = el('div', 'body');
  if (m.role === 'user') body.textContent = m.text; else body.innerHTML = markdown(m.text);
  if (busy && !m.text) body.append(el('span', 'wait', 'Thinking' + (job.secs ? ', ' + job.secs + ' s' : '')));
  node.replaceChildren(el('span', 'sr', m.role === 'user' ? 'You' : 'Gemini'), body);
  if (m.files?.length) node.append(el('div', 'names', 'Attached: ' + m.files.map(f => f.name).join(', ')));
  if (m.error) node.append(el('p', 'error', m.error));
  if (m.role === 'model' && !busy) {
    const acts = el('div', 'acts');
    if (m.text) acts.append(btn('Copy', 'quiet', e => copy(m.text, e.target)));
    if (m === current?.msgs.at(-1)) acts.append(btn('Try again', 'quiet', retry));
    if (m.took != null) acts.append(el('span', 'took', m.took + ' s'));
    node.append(acts);
  }
}

function drawThread() {
  const t = $('thread');
  if (!current) {
    const d = el('div', 'empty');
    d.innerHTML = '<svg viewBox="0 0 150 70" width="150" height="70" aria-hidden="true"><path class="link" d="M14 56 128 16"/><circle class="you" cx="14" cy="56" r="8"/><circle class="bot" cx="128" cy="16" r="11"/></svg>';
    d.append(el('h1', '', apiKey ? 'Start a chat' : 'Add your API key to start'),
      el('p', '', apiKey ? 'Ask a question, paste code, or attach an image or PDF.' : 'Castor talks to Gemini through Google’s API, so it needs a key from Google AI Studio.'));
    if (!apiKey) d.append(btn('Add key', '', openSettings));
    t.replaceChildren(d);
  } else t.replaceChildren(...current.msgs.map(m => { const n = el('article'); fillMessage(n, m); return n; }));
}

const nearEnd = () => { const s = $('scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 90; };
const toEnd = () => { $('scroll').scrollTop = $('scroll').scrollHeight; };
let queued = false;
function drawReply() {
  if (queued) return; queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!job || job.chat !== current) return;
    const stick = nearEnd();
    fillMessage($('thread').lastElementChild, job.msg);
    if (stick) toEnd();
  });
}
function drawSend() { $('send').textContent = job ? 'Stop' : 'Send'; }
function drawFiles() {
  $('files').replaceChildren(...pending.map(f => {
    const b = btn(f.name + ' ×', '', () => { pending = pending.filter(x => x !== f); drawFiles(); });
    b.setAttribute('aria-label', 'Remove ' + f.name); return b;
  }));
}
async function copy(text, b) {
  try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Copy failed'; }
  setTimeout(() => { b.textContent = 'Copy'; }, 1500);
}

/* ---------- chats ---------- */
function openChat(c) { current = c; closeMenu(); drawChats(); drawThread(); toEnd(); $('input').focus(); }
function removeChat(c) {
  if (!confirm('Delete "' + c.title + '"?')) return;
  if (job?.chat === c) job.ctrl.abort();
  chats = chats.filter(x => x !== c);
  if (current === c) current = null;
  saveChats(); drawChats(); drawThread();
}

/* ---------- Gemini ---------- */
function explain(status, msg = '') {
  if (/api key/i.test(msg) && (status === 400 || status === 403)) return 'Google rejected this API key. Check it in Key and settings.';
  if (status === 404) return 'This model isn’t available for your key. Pick another one at the top.';
  if (status === 429) return 'You’ve hit the usage limit for this model. Wait a minute, or switch to a Flash-Lite model.';
  if (status >= 500) return 'Gemini is overloaded or down right now. Try again in a moment.';
  return 'Gemini returned an error (' + status + '). ' + msg;
}
async function call(path, opts = {}, key = apiKey) {
  let res;
  try { res = await fetch(API + path, { ...opts, headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' } }); }
  catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Can’t reach generativelanguage.googleapis.com. Check your connection. This network may block the API too.');
  }
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(explain(res.status, j.error?.message)); }
  return res;
}

function toContents(msgs) {
  return msgs.map(m => {
    const parts = (m.files || []).map(f => f.data ? { inlineData: { mimeType: f.type, data: f.data } } : { text: '[Earlier attachment, no longer available: ' + f.name + ']' });
    if (m.text) parts.push({ text: m.text });
    return { role: m.role, parts };
  }).filter(c => c.parts.length);
}

// How long the model thinks before it answers. Thinking is the main cause of slow replies.
function thinking() {
  if (speed === 'balanced' || !/^gemini-([3-9]|flash|pro)/.test(model)) return null;
  if (speed === 'deep') return { thinkingLevel: 'high' };
  return { thinkingLevel: /flash-lite|^gemini-3\.6-flash|^gemini-3-flash/.test(model) ? 'minimal' : 'low' };
}

async function reply(chat) {
  const body = { contents: toContents(chat.msgs) }, think = thinking();
  if (think) body.generationConfig = { thinkingConfig: think };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const began = Date.now(), secs = () => Math.round((Date.now() - began) / 1000);
  const msg = { role: 'model', text: '' }, mine = { chat, msg, ctrl: new AbortController() };
  job = mine; chat.msgs.push(msg);
  drawChats(); drawThread(); drawSend(); toEnd(); say('Gemini is replying');
  const tick = setInterval(() => { if (!msg.text) { mine.secs = secs(); drawReply(); } }, 1000);
  let reason = '';
  try {
    const path = 'models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse';
    const post = () => call(path, { method: 'POST', body: JSON.stringify(body), signal: mine.ctrl.signal });
    const res = await post().catch(e => {
      if (!body.generationConfig || !/thinking/i.test(e.message)) throw e;
      delete body.generationConfig; return post(); // this model doesn't take a thinking level
    });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    const take = line => {
      if (!line.startsWith('data:')) return;
      const d = JSON.parse(line.slice(5));
      if (d.error) throw new Error(explain(d.error.code, d.error.message));
      const c = d.candidates?.[0];
      for (const p of c?.content?.parts || []) if (p.text && !p.thought) msg.text += p.text;
      reason = d.promptFeedback?.blockReason || c?.finishReason || reason;
      drawReply();
    };
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      buf += value || '';
      const lines = buf.split(/\r?\n/); buf = done ? '' : lines.pop();
      lines.forEach(take);
      if (done) break;
    }
    if (reason === 'MAX_TOKENS') msg.error = 'The reply hit the length limit. Send “continue” for the rest.';
    else if (reason && reason !== 'STOP') msg.error = 'Gemini stopped this reply (' + reason.toLowerCase().replace(/_/g, ' ') + ').';
    else if (!msg.text) msg.error = 'Gemini sent an empty reply. Try again.';
  } catch (e) {
    msg.error = e.name === 'AbortError' ? (msg.text ? '' : 'Stopped.') : e instanceof SyntaxError || e instanceof TypeError ? 'The connection dropped partway. Try again.' : e.message;
  }
  clearInterval(tick); msg.took = secs();
  job = null;
  say(msg.error || 'Reply finished');
  if (chats.includes(chat)) saveChats();
  if (current === chat) { const stick = nearEnd(); fillMessage($('thread').lastElementChild, msg); if (stick) toEnd(); }
  drawSend();
}

function send(e) {
  e.preventDefault();
  if (job) { job.ctrl.abort(); return; }
  const text = $('input').value.trim();
  if (!text && !pending.length) return;
  if (!apiKey) { openSettings(); return; }
  if (!current) current = { title: (text || pending[0].name).slice(0, 60), msgs: [] };
  current.msgs.push({ role: 'user', text, files: pending.length ? pending : undefined });
  chats = [current, ...chats.filter(c => c !== current)];
  pending = []; $('input').value = ''; fit(); drawFiles(); saveChats();
  reply(current);
}
function retry() {
  if (job || !current) return;
  if (!apiKey) { openSettings(); return; }
  if (current.msgs.at(-1).role === 'model') current.msgs.pop();
  reply(current);
}

/* ---------- models ---------- */
function drawModels(list) {
  if (!list.some(m => m.id === model)) model = list.some(m => m.id === DEFAULT_MODEL) ? DEFAULT_MODEL : list[0].id;
  $('model').replaceChildren(...list.map(m => new Option(m.name, m.id, false, m.id === model)));
}
async function loadModels(key = apiKey) {
  const j = await (await call('models?pageSize=1000', {}, key)).json();
  const list = (j.models || []).map(m => ({ id: m.name.replace('models/', ''), name: m.displayName || m.name, how: m.supportedGenerationMethods || [] }))
    .filter(m => m.how.includes('generateContent') && /^gemini-/.test(m.id) && !/image|tts|audio|live|embed|robot|computer|customtools/.test(m.id));
  if (list.length) drawModels(list);
}

/* ---------- files ---------- */
async function addFiles(files) {
  for (const f of files) {
    const used = pending.reduce((n, p) => n + p.size, 0);
    if (used + f.size > MAX_FILES) { alert(f.name + ' is too big. Attachments can total 14 MB per message.'); continue; }
    const url = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
    const type = /^image\/|^application\/pdf$/.test(f.type) ? f.type : 'text/plain';
    pending.push({ name: f.name || 'pasted image', type, size: f.size, data: url.slice(url.indexOf(',') + 1) });
  }
  drawFiles(); $('input').focus();
}

/* ---------- settings ---------- */
function openSettings() {
  closeMenu();
  $('key').value = apiKey; $('system').value = system; $('setError').textContent = '';
  $('remember').checked = !apiKey || !!store.get('key', '');
  $('settings').showModal();
}
async function saveSettings(e) {
  e.preventDefault();
  const k = $('key').value.trim();
  $('setError').textContent = '';
  if (k) {
    $('save').disabled = true; $('save').textContent = 'Checking key';
    try { await loadModels(k); } catch (err) { $('setError').textContent = err.message; return; }
    finally { $('save').disabled = false; $('save').textContent = 'Save'; }
  }
  apiKey = k; system = $('system').value.trim();
  store.set('system', system);
  store.set('key', $('remember').checked ? k : '');
  if ($('remember').checked) sessionStorage.removeItem('castor.key'); else sessionStorage.setItem('castor.key', k);
  $('settings').close(); if (!current) drawThread(); $('input').focus();
}
function closeMenu() { document.body.classList.remove('menu'); $('menu').setAttribute('aria-expanded', 'false'); }

/* ---------- wiring ---------- */
function fit() { if (CSS.supports('field-sizing', 'content')) return; const i = $('input'); i.style.height = 'auto'; i.style.height = i.scrollHeight + 'px'; }
$('composer').addEventListener('submit', send);
$('input').addEventListener('input', fit);
$('input').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  if (e.isComposing || e.keyCode === 229 || job) return; // still composing text, or a reply is running
  $('composer').requestSubmit();
});
$('input').addEventListener('paste', e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles([...e.clipboardData.files]); } });
$('attach').onclick = () => $('picker').click();
$('picker').onchange = async e => { await addFiles([...e.target.files]); e.target.value = ''; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });
$('thread').addEventListener('click', e => { if (e.target.matches('.copy')) copy(e.target.closest('.code').querySelector('code').textContent, e.target); });
$('new').onclick = () => openChat(null);
$('model').onchange = e => { model = e.target.value; store.set('model', model); };
$('speed').value = speed;
$('speed').onchange = e => { speed = e.target.value; store.set('speed', speed); };
$('openSettings').onclick = openSettings;
$('setForm').addEventListener('submit', saveSettings);
$('cancel').onclick = () => $('settings').close();
$('wipe').onclick = () => {
  if (!confirm('Delete every chat and the saved key from this browser?')) return;
  job?.ctrl.abort();
  for (const k of ['chats', 'key', 'system', 'model', 'speed']) localStorage.removeItem('castor.' + k);
  sessionStorage.removeItem('castor.key');
  chats = []; current = null; apiKey = ''; system = '';
  $('settings').close(); drawChats(); drawThread();
};
$('menu').onclick = e => { e.stopPropagation(); $('menu').setAttribute('aria-expanded', String(document.body.classList.toggle('menu'))); };
document.querySelector('main').addEventListener('click', closeMenu);
addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

drawModels(FALLBACK.map(id => ({ id, name: id })));
drawChats(); drawThread();
if (apiKey) loadModels().catch(e => say(e.message));
