(() => {
  if (window.__fbReplierLoaded) return;
  window.__fbReplierLoaded = true;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const txt = el => (el.innerText || el.textContent || '').trim();
  const visible = el => !!(el && el.offsetParent !== null);

  const state = { running: false, stop: false, status: 'Idle', scanned: false, commenters: [] };

  /* ---------- helpers ---------- */

  async function waitOrStop(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (state.stop) return false;
      await sleep(200);
    }
    return !state.stop;
  }

  function buttons(root) {
    return [...root.querySelectorAll('div[role="button"], span[role="button"], a[role="button"]')].filter(visible);
  }

  function postKey() {
    const p = new URLSearchParams(location.search);
    return location.pathname + '|' + (p.get('story_fbid') || p.get('fbid') || p.get('v') || '');
  }

  function getComments() {
    // top-level comments only; replies are labelled "Reply by ..."
    return [...document.querySelectorAll('[role="article"][aria-label^="Comment by"]')];
  }

  function getName(article) {
    const links = [...article.querySelectorAll('a[role="link"]')];
    for (const a of links) {
      const t = txt(a);
      if (t && t.length < 80 && !/^\d+\s*(s|m|h|d|w|y)$/i.test(t)) return t;
    }
    let label = (article.getAttribute('aria-label') || '').replace(/^Comment by\s+/i, '');
    label = label.replace(/\s+\d+\s*(seconds?|minutes?|hours?|days?|weeks?|months?|years?|s|m|h|d|w|y)\b.*$/i, '')
                 .replace(/\s+(a|an)\s+(minute|hour|day|week|month|year)\b.*$/i, '')
                 .replace(/\s+(yesterday|just now)\b.*$/i, '');
    return label.trim();
  }

  function getKey(article, name) {
    const link = article.querySelector('a[href*="comment_id="]');
    if (link) {
      try { return 'id:' + new URL(link.href).searchParams.get('comment_id'); } catch (e) {}
    }
    return 'tx:' + name + '|' + txt(article).slice(0, 60);
  }

  /* ---------- loading all comments ---------- */

  async function setAllComments() {
    const sort = buttons(document).find(b => /^(most relevant|newest|top comments)$/i.test(txt(b)));
    if (!sort) return;
    sort.click();
    await sleep(800);
    const item = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')]
      .find(i => /all comments/i.test(txt(i)));
    if (item) { item.click(); await sleep(2000); }
    else document.body.click();
  }

  async function loadAllComments() {
    state.status = 'Loading comments...';
    await setAllComments();
    const re = /^(view|see)\s+(all\s+)?(\d+\s+)?(more|previous|earlier)?\s*comments?$/i;
    let misses = 0, rounds = 0;
    while (!state.stop && misses < 3 && rounds < 300) {
      rounds++;
      const btn = buttons(document).find(b => re.test(txt(b)) && !/repl/i.test(txt(b)));
      if (btn) {
        misses = 0;
        btn.scrollIntoView({ block: 'center' });
        btn.click();
        state.status = `Loading comments... (${getComments().length} loaded)`;
        await sleep(1800 + rand(0, 800));
      } else {
        misses++;
        const all = getComments();
        if (all.length) all[all.length - 1].scrollIntoView({ block: 'center' });
        await sleep(1500);
      }
    }
  }

  /* ---------- replying ---------- */

  function caretToEnd(box) {
    const sel = getSelection();
    const range = document.createRange();
    range.selectNodeContents(box);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function findBoxNear(article) {
    let node = article;
    for (let i = 0; i < 8 && node; i++) {
      const boxes = [...node.querySelectorAll('div[contenteditable="true"][role="textbox"]')].filter(visible);
      if (boxes.length) return boxes[boxes.length - 1];
      node = node.parentElement;
    }
    return null;
  }

  function pressEnter(box) {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      box.dispatchEvent(new KeyboardEvent(type, {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    }
  }

  async function replyTo(article, name, cfg) {
    article.scrollIntoView({ block: 'center' });
    await sleep(600);

    const replyBtn = buttons(article).find(b => /^reply$/i.test(txt(b)));
    if (!replyBtn) return 'no reply button';
    replyBtn.click();
    await sleep(1300);

    let box = document.activeElement;
    if (!(box && box.isContentEditable)) box = findBoxNear(article);
    if (!box) return 'no reply box';
    box.focus();
    caretToEnd(box);

    // Facebook normally pre-fills the commenter's tag. If not, add it manually.
    const firstName = name.split(/\s+/)[0].toLowerCase();
    if (!txt(box).toLowerCase().includes(firstName)) {
      document.execCommand('insertText', false, '@' + name);
      await sleep(1800);
      const opt = [...document.querySelectorAll('[role="listbox"] [role="option"], ul[role="listbox"] li')].find(visible);
      if (!opt) return 'could not tag ' + name;
      opt.click();
      await sleep(600);
      caretToEnd(box);
    }

    const current = box.innerText || '';
    const prefix = /\s$/.test(current) ? '' : ' ';
    document.execCommand('insertText', false, prefix + cfg.message);
    await sleep(500);

    pressEnter(box);
    await sleep(2200);

    // if our message is still sitting in the box, the submit failed
    if (document.contains(box) && txt(box).includes(cfg.message)) return 'submit failed';
    return null;
  }

  /* ---------- main loop ---------- */

  async function run(cfg) {
    state.running = true;
    state.stop = false;
    const stored = (await chrome.storage.local.get('replied')).replied || [];
    const repliedSet = new Set(stored);
    const pk = postKey();
    const include = Array.isArray(cfg.include) ? new Set(cfg.include) : null;
    document.querySelectorAll('[data-fbr-done]').forEach(e => delete e.dataset.fbrDone);
    let sent = 0, failures = 0, skipped = 0;

    try {
      while (!state.stop && sent < cfg.max) {
        let target = null;
        for (const a of getComments()) {
          const name = getName(a);
          if (!name) continue;
          const key = getKey(a, name);
          const nameKey = 'nm:' + pk + '|' + name.toLowerCase();
          if (repliedSet.has(key) || a.dataset.fbrDone) continue;
          if (include && !include.has(name.toLowerCase())) { a.dataset.fbrDone = '1'; skipped++; continue; }
          if (cfg.onePerPerson && repliedSet.has(nameKey)) { a.dataset.fbrDone = '1'; skipped++; continue; }
          target = { a, name, key, nameKey };
          break;
        }
        if (!target) { state.status = `Done. Sent ${sent}, skipped ${skipped}.`; return; }

        state.status = `Replying to ${target.name} (${sent + 1}/${cfg.max})...`;
        const err = await replyTo(target.a, target.name, cfg);
        target.a.dataset.fbrDone = '1';

        if (err) {
          failures++;
          state.status = `Failed on ${target.name}: ${err} (${failures}/3 failures)`;
          if (failures >= 3) { state.status = `Stopped after 3 failures. Last: ${err}`; return; }
          await sleep(2000);
          continue;
        }

        failures = 0;
        sent++;
        repliedSet.add(target.key);
        repliedSet.add(target.nameKey);
        await chrome.storage.local.set({ replied: [...repliedSet].slice(-5000) });

        if (sent >= cfg.max) break;
        const wait = rand(cfg.minDelay, cfg.maxDelay);
        state.status = `Sent ${sent}. Waiting ${Math.round(wait)}s...`;
        if (!(await waitOrStop(wait * 1000))) break;
      }
      state.status = state.stop ? `Stopped. Sent ${sent}.` : `Finished. Sent ${sent}, skipped ${skipped}.`;
    } catch (e) {
      state.status = 'Error: ' + e.message;
    } finally {
      state.running = false;
    }
  }

  /* ---------- scanning commenters ---------- */

  async function collectCommenters() {
    const repliedSet = new Set((await chrome.storage.local.get('replied')).replied || []);
    const pk = postKey();
    const map = new Map();
    for (const a of getComments()) {
      const name = getName(a);
      if (!name) continue;
      const lc = name.toLowerCase();
      const key = getKey(a, name);
      let e = map.get(lc);
      if (!e) {
        e = { name, lc, count: 0, snippet: '', keys: [] };
        map.set(lc, e);
      }
      e.count++;
      e.keys.push(key);
      if (!e.snippet) e.snippet = txt(a).replace(name, '').trim().slice(0, 80);
    }
    return [...map.values()].map(e => ({
      name: e.name,
      lc: e.lc,
      count: e.count,
      snippet: e.snippet,
      replied: repliedSet.has('nm:' + pk + '|' + e.lc) || e.keys.every(k => repliedSet.has(k))
    }));
  }

  async function scan() {
    state.running = true;
    state.stop = false;
    try {
      await loadAllComments();
      state.commenters = await collectCommenters();
      state.scanned = true;
      const total = state.commenters.reduce((n, c) => n + c.count, 0);
      state.status = state.stop
        ? `Stopped early. ${state.commenters.length} commenters found so far.`
        : `Found ${state.commenters.length} commenters (${total} comments).`;
    } catch (e) {
      state.status = 'Error: ' + e.message;
    } finally {
      state.running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'scan') {
      if (!state.running) scan();
      sendResponse({ ok: true });
    } else if (msg.type === 'start') {
      if (!state.running) run(msg.cfg);
      sendResponse({ ok: true });
    } else if (msg.type === 'stop') {
      state.stop = true;
      sendResponse({ ok: true });
    } else if (msg.type === 'status') {
      sendResponse({
        status: state.status,
        running: state.running,
        scanned: state.scanned,
        postKey: postKey(),
        commenters: state.commenters
      });
    }
    return true;
  });
})();
