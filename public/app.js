// Yazı UI logic — vanilla JS, no framework. build:web only generates the
// PWA icons and copies the rules-only client checker into public/lib/.
// Flow: Yoxla -> instant local result renders -> AZLEKS enrichment (if the
// toggle is on) updates the list when it returns. The writer never waits
// for the network to see their results.
'use strict';

const $ = (id) => document.getElementById(id);
const els = {
  text: $('text'), check: $('check'), acceptAll: $('accept-all'),
  azleks: $('azleks'), saved: $('saved'), words: $('words'),
  message: $('message'), issues: $('issues'),
  status: $('status'), warning: $('dict-warning'),
  installBox: $('install-box'), install: $('install'),
  installHow: $('install-how'), installSteps: $('install-steps'),
};
const STORAGE_KEY = 'yazi-text-v1';
const TOGGLE_KEY = 'yazi-azleks-v1';

let checkedText = null; // exact text the current issues belong to
let issues = [];
let enrichToken = 0; // discards stale enrichment replies

function wordCount(text) {
  const m = text.trim().match(/\S+/g);
  return m ? m.length : 0;
}

function refreshMeta() {
  els.words.textContent = `${wordCount(els.text.value)} söz`;
}

function autosave() {
  try {
    localStorage.setItem(STORAGE_KEY, els.text.value);
    els.saved.textContent = 'Avtomatik yadda saxlanıldı ✓';
  } catch {
    els.saved.textContent = '';
  }
  refreshMeta();
}

function restore() {
  try {
    els.text.value = localStorage.getItem(STORAGE_KEY) || '';
    const toggle = localStorage.getItem(TOGGLE_KEY);
    if (toggle !== null) els.azleks.checked = toggle === '1';
  } catch { /* private mode etc. — start empty */ }
  refreshMeta();
}

async function loadStatus() {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) throw new Error(`status ${res.status}`);
    const data = await res.json();
    els.status.textContent = data.network?.label === 'Local only'
      ? 'Yalnız bu kompüterdə işləyir'
      : `Rejim: ${data.network.label}`;
    if (data.dictionary?.degraded) els.warning.hidden = false;
    if (!data.azleksEnabled) {
      els.azleks.checked = false;
      els.azleks.disabled = true;
    }
  } catch {
    // Installed PWA / Android shell with no server reachable: punctuation
    // rules still run on-device, spelling + AZLEKS honestly do not.
    els.status.textContent = 'Serverə qoşulmaq olmadı — yalnız durğu işarələri bu cihazda yoxlanılır';
    els.azleks.checked = false;
    els.azleks.disabled = true;
  }
}

function issueCard(issue, index) {
  const card = document.createElement('article');
  card.className = `issue ${issue.severity}`;

  const change = document.createElement('p');
  change.className = 'change';
  const from = document.createElement('span');
  from.className = 'from';
  from.textContent = issue.original;
  change.append(from);
  if (issue.replacement !== null && issue.replacement !== undefined) {
    const arrow = document.createElement('span');
    arrow.className = 'arrow';
    arrow.textContent = '→';
    const to = document.createElement('span');
    to.className = 'to';
    to.textContent = issue.replacement === '' ? '(silinsin)' : issue.replacement;
    change.append(arrow, to);
  }
  card.append(change);

  const why = document.createElement('p');
  why.className = 'why';
  why.textContent = issue.explanation_az;
  card.append(why);

  const alts = (issue.suggestions || []).filter((s) => s !== issue.replacement);
  if (alts.length) {
    const row = document.createElement('p');
    row.className = 'alts';
    row.append(document.createTextNode('Başqa variantlar: '));
    for (const alt of alts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = alt;
      b.addEventListener('click', () => accept(index, alt));
      row.append(b);
    }
    card.append(row);
  }

  const actions = document.createElement('div');
  actions.className = 'actions';
  if (issue.replacement !== null && issue.replacement !== undefined) {
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'accept';
    ok.textContent = 'Qəbul et';
    ok.addEventListener('click', () => accept(index, issue.replacement));
    actions.append(ok);
  }
  const no = document.createElement('button');
  no.type = 'button';
  no.textContent = 'Rədd et';
  no.addEventListener('click', () => {
    issues.splice(index, 1);
    render();
  });
  actions.append(no);
  card.append(actions);
  return card;
}

function render(note) {
  els.issues.replaceChildren(...issues.map(issueCard));
  els.acceptAll.hidden = !issues.some((i) => i.replacement !== null && i.replacement !== undefined);
  if (note !== undefined) {
    els.message.textContent = note;
  } else if (checkedText === null) {
    els.message.textContent = '';
  } else if (issues.length === 0) {
    els.message.textContent = 'Səhv tapılmadı. Əla yazmısınız! 🎉';
  } else {
    els.message.textContent = `${issues.length} təklif tapıldı. Hər birinə baxıb qəbul və ya rədd edin.`;
  }
}

function guardFresh() {
  if (els.text.value !== checkedText) {
    els.message.textContent = 'Mətn dəyişib. Zəhmət olmasa yenidən «Yoxla» düyməsini basın.';
    return false;
  }
  return true;
}

function accept(index, replacement) {
  if (!guardFresh()) return;
  const issue = issues[index];
  if (!issue) return;
  const delta = replacement.length - (issue.end - issue.start);
  els.text.value = els.text.value.slice(0, issue.start)
    + replacement
    + els.text.value.slice(issue.end);
  checkedText = els.text.value;
  issues.splice(index, 1);
  // Shift later spans so the remaining cards still point at the right text.
  for (const other of issues) {
    if (other.start >= issue.end) {
      other.start += delta;
      other.end += delta;
    }
  }
  autosave();
  render();
}

els.acceptAll.addEventListener('click', () => {
  if (!guardFresh()) return;
  const sorted = [...issues]
    .filter((i) => i.replacement !== null && i.replacement !== undefined)
    .sort((a, b) => b.start - a.start);
  let text = els.text.value;
  for (const issue of sorted) {
    text = text.slice(0, issue.start) + issue.replacement + text.slice(issue.end);
  }
  els.text.value = text;
  checkedText = text;
  issues = issues.filter((i) => i.replacement === null || i.replacement === undefined);
  autosave();
  render();
});

async function enrich(text, localIssues, token) {
  try {
    const res = await fetch('/api/enrich', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, issues: localIssues }),
    });
    const data = await res.json();
    if (token !== enrichToken || els.text.value !== text) return; // stale
    if (data.enriched > 0) {
      issues = data.issues;
      render(`AZLEKS lüğəti ${data.enriched} sözə əlavə baxdı. Cəmi ${issues.length} təklif var.`);
    } else {
      render();
    }
  } catch {
    if (token === enrichToken) render(); // offline: local result stands
  }
}

els.check.addEventListener('click', async () => {
  const text = els.text.value;
  if (!text.trim()) {
    els.message.textContent = 'Əvvəlcə mətn yazın.';
    els.text.focus();
    return;
  }
  els.check.disabled = true;
  els.message.textContent = 'Yoxlanılır…';
  const token = ++enrichToken;
  try {
    const res = await fetch('/api/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`check ${res.status}`);
    const data = await res.json();
    checkedText = data.text;
    if (els.text.value !== data.text) els.text.value = data.text; // NFC
    issues = data.issues;
    if (data.dictionary?.degraded) els.warning.hidden = false;
    render(); // local result first — never wait for AZLEKS
    if (els.azleks.checked && data.enrichable > 0) {
      els.message.textContent += ' AZLEKS lüğəti arxa planda yoxlayır…';
      enrich(data.text, data.issues, token);
    }
  } catch {
    // No server (installed PWA offline, Android shell): run the strict
    // punctuation rules on-device and say plainly that spelling/AZLEKS
    // were not checked. Never fake a full check.
    try {
      const { checkRulesOnly } = await import('./lib/client-check.js');
      const data = checkRulesOnly(text);
      checkedText = data.text;
      if (els.text.value !== data.text) els.text.value = data.text; // NFC
      issues = data.issues;
      render(issues.length === 0
        ? 'Durğu işarələrində səhv tapılmadı. (Server yoxdur — yazılış və AZLEKS yoxlanılmadı.)'
        : `${issues.length} durğu təklifi tapıldı. (Server yoxdur — yazılış və AZLEKS yoxlanılmadı.)`);
    } catch {
      els.message.textContent = 'Yoxlama alınmadı. Proqram işləyirmi?';
    }
  } finally {
    els.check.disabled = false;
  }
});

els.text.addEventListener('input', autosave);
els.azleks.addEventListener('change', () => {
  try { localStorage.setItem(TOGGLE_KEY, els.azleks.checked ? '1' : '0'); } catch { /* ignore */ }
});

restore();
loadStatus();

// --- PWA: offline shell + install prompt -----------------------------------
// Registration is best-effort: file://, the Android WebView and older
// browsers simply skip it and the page works as before.
if ('serviceWorker' in navigator
  && (location.protocol === 'https:' || location.hostname === 'localhost'
    || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* shell stays online-only */ });
}

const isInstalled = window.matchMedia?.('(display-mode: standalone)').matches
  || window.navigator.standalone === true;
let deferredInstall = null;

if (!isInstalled) {
  // Show the box even without beforeinstallprompt: the "Necə quraşdırılır?"
  // instructions cover Windows Edge/Chrome and Android Chrome menus.
  els.installBox.hidden = false;
  els.install.hidden = true; // until the browser offers a real prompt
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    els.install.hidden = false;
  });
  els.install.addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null;
    els.install.hidden = true;
    if (choice?.outcome === 'accepted') els.installBox.hidden = true;
  });
  els.installHow.addEventListener('click', () => {
    els.installSteps.hidden = !els.installSteps.hidden;
  });
  window.addEventListener('appinstalled', () => {
    els.installBox.hidden = true;
  });
}
