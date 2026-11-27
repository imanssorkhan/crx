const $ = id => document.getElementById(id);
const defaults = { message: '- sent.', minDelay: 8, maxDelay: 20, max: 20, onePerPerson: true };

let commenters = [];
let unchecked = new Set(); // lowercase names the user excluded
let postKey = '';
let lastListSig = '';

function readCfg() {
  return {
    message: $('message').value.trim(),
    minDelay: Math.max(3, +$('minDelay').value || 8),
    maxDelay: Math.max(3, +$('maxDelay').value || 20),
    max: Math.max(1, +$('max').value || 20),
    onePerPerson: $('onePerPerson').checked
  };
}

function fillCfg(c) {
  $('message').value = c.message;
  $('minDelay').value = c.minDelay;
  $('maxDelay').value = c.maxDelay;
  $('max').value = c.max;
  $('onePerPerson').checked = c.onePerPerson;
}

async function send(msg) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch (e) {
    $('status').textContent = 'Open a Facebook post, then reload the tab and try again.';
    return null;
  }
}

function saveSelection() {
  chrome.storage.local.set({ ['excl:' + postKey]: [...unchecked] });
}

function updateCount() {
  const eligible = commenters.filter(c => !c.replied);
  const sel = eligible.filter(c => !unchecked.has(c.lc)).length;
  $('count').textContent = `${sel} of ${eligible.length} selected`;
}

function visibleItems() {
  const q = $('search').value.trim().toLowerCase();
  return commenters.filter(c => !q || c.lc.includes(q));
}

function renderList() {
  const list = $('list');
  list.textContent = '';
  for (const c of visibleItems()) {
    const row = document.createElement('label');
    row.className = 'item' + (c.replied ? ' disabled' : '');
    row.title = c.snippet || '';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !c.replied && !unchecked.has(c.lc);
    cb.disabled = c.replied;
    cb.onchange = () => {
      if (cb.checked) unchecked.delete(c.lc); else unchecked.add(c.lc);
      saveSelection();
      updateCount();
    };

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = c.name;

    row.append(cb, nm);

    if (c.count > 1) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = c.count + ' comments';
      row.append(b);
    }
    if (c.replied) {
      const b = document.createElement('span');
      b.className = 'badge done';
      b.textContent = 'replied';
      row.append(b);
    }
    list.append(row);
  }
  updateCount();
}

function setAll(checked) {
  for (const c of visibleItems()) {
    if (c.replied) continue;
    if (checked) unchecked.delete(c.lc); else unchecked.add(c.lc);
  }
  saveSelection();
  renderList();
}

async function refresh() {
  const s = await send({ type: 'status' });
  if (!s) return;
  $('status').textContent = s.status;
  $('scan').disabled = s.running;
  postKey = s.postKey;

  if (s.scanned) {
    const sig = s.commenters.map(c => c.lc + c.replied + c.count).join('|');
    if (sig !== lastListSig) {
      lastListSig = sig;
      commenters = s.commenters;
      const r = await chrome.storage.local.get('excl:' + postKey);
      unchecked = new Set(r['excl:' + postKey] || []);
      $('listWrap').style.display = 'block';
      renderList();
    }
  }
}

$('scan').onclick = async () => {
  lastListSig = '';
  await send({ type: 'scan' });
  refresh();
};

$('start').onclick = async () => {
  if (!commenters.length) { $('status').textContent = 'Click "Load commenters" first.'; return; }
  const cfg = readCfg();
  if (cfg.minDelay > cfg.maxDelay) cfg.maxDelay = cfg.minDelay;
  await chrome.storage.local.set({ cfg });
  cfg.include = commenters.filter(c => !c.replied && !unchecked.has(c.lc)).map(c => c.lc);
  if (!cfg.include.length) { $('status').textContent = 'No commenters selected.'; return; }
  await send({ type: 'start', cfg });
  refresh();
};

$('stop').onclick = async () => { await send({ type: 'stop' }); refresh(); };
$('reset').onclick = async () => {
  await chrome.storage.local.set({ replied: [] });
  $('status').textContent = 'History cleared. Click "Load commenters" to refresh the list.';
};
$('selAll').onclick = () => setAll(true);
$('selNone').onclick = () => setAll(false);
$('search').oninput = renderList;

chrome.storage.local.get('cfg').then(r => fillCfg({ ...defaults, ...(r.cfg || {}) }));
refresh();
setInterval(refresh, 1000);
