// Yazı UI — Grammarly-style live editor, vanilla JS, no framework.
//
// How it works:
//   * A transparent-text <textarea> sits over a highlight backdrop with
//     identical font metrics. Typing/caret/selection belong to the
//     textarea (stable on Android); the backdrop only paints wavy
//     underlines, so re-rendering highlights never moves the caret.
//   * Checking is live: ~750 ms after typing stops. Local result renders
//     immediately; AZLEKS enrichment updates in the background and stale
//     replies (text changed meanwhile) are discarded.
//   * Colours: red spelling, yellow punctuation/grammar, blue style,
//     purple clarity. Grandpa mode: big font, red + yellow only.
//   * No server (PWA offline / Android shell): spelling + punctuation +
//     style run on-device via lib/client-check.js with the compact
//     dictionary (dict/az-compact.txt, lazy-loaded once, SW-cached).
//     Only AZLEKS needs the server; if the dictionary asset fails to
//     load, the UI says plainly that spelling was not checked.

import {
  acceptAllSafe,
  applyFix,
  buildSegments,
  colorForIssue,
  COLOR_LABEL_AZ,
  filterIgnored,
  groupIssues,
  ignoreKey,
  isSafeAutoFix,
  issueIndexAtOffset,
  stepIssueIndex,
  visibleIssues,
} from './editor-core.js';

const $ = (id) => document.getElementById(id);
const els = {
  text: $('text'), backdropInner: $('backdrop-inner'),
  recheck: $('recheck'), grandpa: $('grandpa'), azleks: $('azleks'),
  saved: $('saved'), words: $('words'), message: $('message'),
  status: $('status'), warning: $('dict-warning'),
  installBox: $('install-box'), install: $('install'),
  installHow: $('install-how'), installSteps: $('install-steps'),
  bubble: $('bubble'), bubbleBadge: $('bubble-badge'),
  panel: $('panel'), panelTitle: $('panel-title'), panelClose: $('panel-close'),
  panelGroups: $('panel-groups'), panelEmpty: $('panel-empty'),
  acceptAll: $('accept-all'), prevIssue: $('prev-issue'), nextIssue: $('next-issue'),
  popover: $('popover'), popoverDot: $('popover-dot'),
  popoverTitle: $('popover-title'), popoverClose: $('popover-close'),
  popoverFrom: $('popover-from'), popoverArrow: $('popover-arrow'),
  popoverTo: $('popover-to'), popoverWhy: $('popover-why'),
  popoverAlts: $('popover-alts'), popoverFix: $('popover-fix'),
  popoverIgnore: $('popover-ignore'), popoverAdd: $('popover-add'),
  bubbleSettings: $('bubble-settings'),
  bubbleAccessibility: $('bubble-accessibility'),
  bubbleOverlay: $('bubble-overlay'),
  bubbleRefresh: $('bubble-refresh'),
  bubbleAccessibilityStatus: $('bubble-accessibility-status'),
  bubbleOverlayStatus: $('bubble-overlay-status'),
};

const STORAGE_KEY = 'yazi-text-v1';
const TOGGLE_KEY = 'yazi-azleks-v1';
const GRANDPA_KEY = 'yazi-grandpa-v1';
const PERSONAL_KEY = 'yazi-personal-v1';
const DEBOUNCE_MS = 750;

let issues = []; // all issues for checkedText, ignored ones filtered out
let checkedText = null;
let activeVisible = -1; // index into visibleIssues()
let ignoredKeys = new Set();
let checkToken = 0;
let debounceTimer = null;
let offlineMode = false;
let offlineSpelling = false; // compact dictionary loaded and used
let dictPromise = null; // lazy one-time dictionary load
let dictError = null; // why the dictionary failed, shown to the user
// Inside the Android app there is no server at all. Trying /api/check
// first only wastes time (and Capacitor's local server answers unknown
// paths itself), so native goes straight to the on-device checker.
const IS_NATIVE = globalThis.Capacitor?.isNativePlatform?.() === true;
let personalWords = new Set(); // user's own words, never flagged

const grandpa = () => els.grandpa.checked;
const visible = () => visibleIssues(issues, { grandpa: grandpa() });

function displayOriginal(issue) {
  // A clarity issue spans a whole sentence; cards show its start only.
  return issue.original.length > 90
    ? `${issue.original.slice(0, 90)}…`
    : issue.original;
}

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

// --- backdrop rendering ------------------------------------------------------

function syncBackdrop() {
  // Match the textarea's text width exactly (scrollbar included) so line
  // wrapping in the backdrop is identical to the textarea's.
  els.backdropInner.style.width = `${els.text.clientWidth}px`;
  els.backdropInner.style.transform =
    `translate(${-els.text.scrollLeft}px, ${-els.text.scrollTop}px)`;
}

function renderBackdrop(withIssues = true) {
  const text = els.text.value;
  const list = withIssues && checkedText === text ? visible() : [];
  const segments = buildSegments(text, list);
  const nodes = segments.map((segment) => {
    if (segment.primary === null) return document.createTextNode(segment.text);
    const span = document.createElement('span');
    const issue = list[segment.primary];
    span.className = `mark ${colorForIssue(issue)}`
      + (segment.primary === activeVisible ? ' active' : '');
    span.textContent = segment.text;
    return span;
  });
  // Trailing newline needs a filler or the backdrop loses a line.
  if (text.endsWith('\n') || text === '') nodes.push(document.createTextNode(' '));
  els.backdropInner.replaceChildren(...nodes);
  syncBackdrop();
}

// --- bubble + panel ------------------------------------------------------------

function renderBubble() {
  const count = visible().length;
  els.bubbleBadge.hidden = count === 0;
  els.bubbleBadge.textContent = String(count);
  els.bubble.classList.toggle('clean', count === 0 && checkedText !== null);
  els.bubble.setAttribute('aria-label', count === 0
    ? 'Səhv tapılmadı'
    : `${count} təklif tapıldı. Siyahını açmaq üçün basın`);
}

function renderPanel() {
  const list = visible();
  els.panelTitle.textContent = list.length
    ? `Təkliflər (${list.length})`
    : 'Təkliflər';
  els.panelEmpty.hidden = list.length > 0;
  els.acceptAll.hidden = !list.some(isSafeAutoFix);
  const groups = groupIssues(list).map((group) => {
    const section = document.createElement('section');
    section.className = 'panel-group';
    const head = document.createElement('h3');
    const dot = document.createElement('span');
    dot.className = `dot ${group.color}`;
    head.append(dot, document.createTextNode(
      `${group.label} (${group.entries.length})`));
    section.append(head);
    for (const { issue, index } of group.entries) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `panel-issue ${group.color}`
        + (index === activeVisible ? ' active' : '');
      const from = document.createElement('span');
      from.className = 'from';
      from.textContent = displayOriginal(issue);
      row.append(from);
      if (issue.replacement !== null && issue.replacement !== undefined) {
        const to = document.createElement('span');
        to.className = 'to';
        to.textContent = ` → ${issue.replacement === '' ? '(silinsin)' : issue.replacement}`;
        row.append(to);
      }
      const why = document.createElement('span');
      why.className = 'why';
      why.textContent = issue.explanation_az;
      row.append(why);
      row.addEventListener('click', () => selectIssue(index, { openPopover: true }));
      section.append(row);
    }
    return section;
  });
  els.panelGroups.replaceChildren(...groups);
}

function offlineNote() {
  if (!offlineMode) return '';
  return offlineSpelling
    ? ' (Server yoxdur — yoxlama bu cihazda aparıldı, yalnız AZLEKS yoxlanılmadı.)'
    : ` (Server yoxdur — lüğət yüklənmədi${dictError ? `: ${dictError}` : ''}. Yazılış və AZLEKS yoxlanılmadı.)`;
}

function renderMessage(note) {
  if (note !== undefined) {
    els.message.textContent = note;
    return;
  }
  const count = visible().length;
  if (!els.text.value.trim()) {
    els.message.textContent = 'Yazmağa başlayın — səhvlər özü altından xətlənəcək.';
  } else if (checkedText !== els.text.value) {
    els.message.textContent = 'Yoxlanılır…';
  } else if (count === 0) {
    els.message.textContent = offlineMode
      ? `Səhv tapılmadı.${offlineNote()}`
      : 'Səhv tapılmadı. Əla yazmısınız! 🎉';
  } else {
    els.message.textContent = `${count} təklif tapıldı. Xətlənmiş sözə basın və ya sağdakı dairəni açın.`
      + offlineNote();
  }
}

function renderAll(note) {
  renderBackdrop();
  renderBubble();
  if (!els.panel.hidden) renderPanel();
  renderMessage(note);
}

// --- popover -------------------------------------------------------------------

function closePopover() {
  els.popover.hidden = true;
}

function openPopover(visibleIndex, anchor = null) {
  const issue = visible()[visibleIndex];
  if (!issue) return;
  activeVisible = visibleIndex;
  const color = colorForIssue(issue);
  els.popoverDot.className = `dot ${color}`;
  els.popoverTitle.textContent = COLOR_LABEL_AZ[color];
  els.popoverFrom.textContent = displayOriginal(issue);
  const hasFix = issue.replacement !== null && issue.replacement !== undefined;
  els.popoverArrow.hidden = !hasFix;
  els.popoverTo.hidden = !hasFix;
  els.popoverTo.textContent = hasFix
    ? (issue.replacement === '' ? '(silinsin)' : issue.replacement)
    : '';
  els.popoverWhy.textContent = issue.explanation_az;
  els.popoverFix.hidden = !hasFix;
  els.popoverAdd.hidden = issue.type !== 'spelling';
  els.popoverFix.textContent = issue.type === 'style' ? 'Belə yaz' : 'Düzəlt';

  const alts = (issue.suggestions || []).filter((s) => s !== issue.replacement);
  els.popoverAlts.replaceChildren();
  if (alts.length) {
    els.popoverAlts.append(document.createTextNode('Başqa variantlar: '));
    for (const alt of alts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = alt;
      b.addEventListener('click', () => fixActive(alt));
      els.popoverAlts.append(b);
    }
  }

  els.popover.hidden = false;
  if (anchor && window.innerWidth > 640) {
    const width = Math.min(380, window.innerWidth - 24);
    const left = Math.max(12, Math.min(anchor.x, window.innerWidth - width - 12));
    const top = Math.min(anchor.y + 14, window.innerHeight - 320);
    els.popover.style.left = `${left}px`;
    els.popover.style.top = `${Math.max(12, top)}px`;
  }
  renderBackdrop();
  if (!els.panel.hidden) renderPanel();
}

function selectIssue(visibleIndex, { openPopover: shouldOpen = false } = {}) {
  const issue = visible()[visibleIndex];
  if (!issue) return;
  activeVisible = visibleIndex;
  els.text.focus({ preventScroll: true });
  els.text.setSelectionRange(issue.start, issue.end);
  const lineHeight = parseFloat(getComputedStyle(els.text).lineHeight) || 36;
  const linesBefore = els.text.value.slice(0, issue.start).split('\n').length - 1;
  els.text.scrollTop = Math.max(0, linesBefore * lineHeight - lineHeight * 2);
  renderBackdrop();
  if (!els.panel.hidden) renderPanel();
  if (shouldOpen) {
    const rect = els.text.getBoundingClientRect();
    openPopover(visibleIndex, { x: rect.left + 24, y: rect.top + 24 });
  }
}

function fixActive(replacement) {
  const list = visible();
  const issue = list[activeVisible];
  if (!issue || checkedText !== els.text.value) return;
  const index = issues.indexOf(issue);
  const result = applyFix(els.text.value, issues, index, replacement);
  els.text.value = result.text;
  checkedText = result.text;
  issues = result.issues;
  activeVisible = -1;
  closePopover();
  autosave();
  renderAll();
  if (result.caret !== null) {
    els.text.focus({ preventScroll: true });
    els.text.setSelectionRange(result.caret, result.caret);
  }
  scheduleCheck(350); // re-check the neighbourhood soon after a fix
}

function addActiveToDictionary() {
  const issue = visible()[activeVisible];
  if (!issue || issue.type !== 'spelling') return;
  personalWords.add(issue.original.toLocaleLowerCase('az'));
  try {
    localStorage.setItem(PERSONAL_KEY, JSON.stringify([...personalWords]));
  } catch { /* private mode: word lasts for this session only */ }
  issues = issues.filter((other) => other !== issue);
  activeVisible = -1;
  closePopover();
  renderAll(`“${issue.original}” şəxsi lüğətə əlavə olundu, bir daha xətlənməyəcək.`);
  scheduleCheck(250);
}

/** Drop spelling issues for words the user added to their dictionary. */
function filterPersonal(list) {
  if (!personalWords.size) return list;
  return list.filter((issue) => issue.type !== 'spelling'
    || !personalWords.has(issue.original.toLocaleLowerCase('az')));
}

function ignoreActive() {
  const issue = visible()[activeVisible];
  if (!issue) return;
  ignoredKeys.add(ignoreKey(els.text.value, issue));
  issues = issues.filter((other) => other !== issue);
  activeVisible = -1;
  closePopover();
  renderAll();
}

// --- checking --------------------------------------------------------------------

async function enrich(text, localIssues, token) {
  try {
    const res = await fetch('/api/enrich', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, issues: localIssues }),
    });
    const data = await res.json();
    if (token !== checkToken || els.text.value !== text) return; // stale
    if (data.enriched > 0) {
      issues = filterPersonal(filterIgnored(text, data.issues, ignoredKeys));
      activeVisible = -1;
      closePopover();
      renderAll(`AZLEKS lüğəti ${data.enriched} sözə əlavə baxdı. Cəmi ${visible().length} təklif var.`);
    }
  } catch {
    // Offline mid-flight: the local result stands.
  }
}

/** Load the compact dictionary once; failures keep their reason. */
function loadDictionary() {
  if (!dictPromise) {
    dictPromise = (async () => {
      const { CompactDictionary } = await import('./lib/spell/compact-dict.js');
      const res = await fetch('./dict/az-compact.txt');
      if (!res.ok) throw new Error(`lüğət faylı tapılmadı (${res.status})`);
      const dict = new CompactDictionary(await res.text());
      if (dict.size === 0) throw new Error('lüğət faylı boşdur');
      dictError = null;
      return dict;
    })().catch((err) => {
      dictError = err?.message || 'naməlum xəta';
      dictPromise = null; // allow a retry on the next check
      return null;
    });
  }
  return dictPromise;
}

/** Spelling + punctuation + style on this device, no server involved. */
async function runOnDeviceCheck(text, token) {
  try {
    const { checkOnDevice } = await import('./lib/client-check.js');
    if (!dictPromise) {
      renderMessage('Lüğət yüklənir, yazılış da bu cihazda yoxlanılacaq…');
    }
    const dictionary = await loadDictionary();
    if (token !== checkToken || els.text.value !== text) return;
    const data = checkOnDevice(text, { dictionary, personalWords });
    offlineMode = true;
    offlineSpelling = data.mode === 'on-device';
    if (data.text !== text) els.text.value = data.text;
    checkedText = data.text;
    issues = filterPersonal(filterIgnored(data.text, data.issues, ignoredKeys));
    activeVisible = -1;
    renderAll();
  } catch (err) {
    if (token === checkToken) {
      renderMessage(`Yoxlama alınmadı: ${err?.message || 'naməlum xəta'}`);
    }
  }
}

async function runCheck() {
  const text = els.text.value;
  const token = ++checkToken;
  if (!text.trim()) {
    issues = [];
    checkedText = text;
    activeVisible = -1;
    closePopover();
    renderAll();
    return;
  }
  if (IS_NATIVE) {
    // Android app: no server exists, never probe for one.
    await runOnDeviceCheck(text, token);
    return;
  }
  try {
    const res = await fetch('/api/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`check ${res.status}`);
    const data = await res.json();
    if (token !== checkToken || els.text.value !== text) return; // stale
    offlineMode = false;
    offlineSpelling = false;
    if (data.text !== text) {
      const caret = els.text.selectionStart;
      els.text.value = data.text;
      els.text.setSelectionRange(
        Math.min(caret, data.text.length), Math.min(caret, data.text.length));
    }
    checkedText = data.text;
    issues = filterPersonal(filterIgnored(data.text, data.issues, ignoredKeys));
    activeVisible = -1;
    if (data.dictionary?.degraded) els.warning.hidden = false;
    renderAll(); // local result first — never wait for AZLEKS
    if (els.azleks.checked && !els.azleks.disabled && data.enrichable > 0) {
      enrich(data.text, data.issues, token);
    }
  } catch {
    if (token !== checkToken || els.text.value !== text) return;
    await runOnDeviceCheck(text, token);
  }
}

function scheduleCheck(delay = DEBOUNCE_MS) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(runCheck, delay);
}

// --- events ------------------------------------------------------------------------

els.text.addEventListener('input', () => {
  autosave();
  closePopover();
  activeVisible = -1;
  renderBackdrop(false); // old underlines no longer match the text
  renderMessage();
  scheduleCheck();
});
els.text.addEventListener('scroll', syncBackdrop);
els.text.addEventListener('click', (event) => {
  if (checkedText !== els.text.value) return;
  const offset = els.text.selectionStart;
  const index = issueIndexAtOffset(visible(), offset);
  if (index >= 0) openPopover(index, { x: event.clientX, y: event.clientY });
  else closePopover();
});
els.text.addEventListener('paste', (event) => {
  // Plain text only: pasted formatting must never enter the editor.
  const plain = event.clipboardData?.getData('text/plain');
  if (plain === undefined || plain === null) return;
  event.preventDefault();
  const { selectionStart, selectionEnd, value } = els.text;
  els.text.value = value.slice(0, selectionStart) + plain + value.slice(selectionEnd);
  const caret = selectionStart + plain.length;
  els.text.setSelectionRange(caret, caret);
  els.text.dispatchEvent(new Event('input', { bubbles: true }));
});

els.recheck.addEventListener('click', () => {
  clearTimeout(debounceTimer);
  runCheck();
});
els.grandpa.addEventListener('change', () => {
  document.body.classList.toggle('grandpa', grandpa());
  try { localStorage.setItem(GRANDPA_KEY, grandpa() ? '1' : '0'); } catch { /* ignore */ }
  activeVisible = -1;
  closePopover();
  renderAll();
  syncBackdrop();
});
els.azleks.addEventListener('change', () => {
  try { localStorage.setItem(TOGGLE_KEY, els.azleks.checked ? '1' : '0'); } catch { /* ignore */ }
  scheduleCheck(50);
});

els.bubble.addEventListener('click', () => {
  const opening = els.panel.hidden;
  els.panel.hidden = !opening;
  els.bubble.setAttribute('aria-expanded', String(opening));
  if (opening) renderPanel();
});
els.panelClose.addEventListener('click', () => {
  els.panel.hidden = true;
  els.bubble.setAttribute('aria-expanded', 'false');
});
els.acceptAll.addEventListener('click', () => {
  if (checkedText !== els.text.value) return;
  const result = acceptAllSafe(els.text.value, issues);
  if (result.applied === 0) return;
  els.text.value = result.text;
  checkedText = null; // offsets changed; the re-check rebuilds the list
  issues = [];
  activeVisible = -1;
  closePopover();
  autosave();
  renderAll(`${result.applied} səhv düzəldildi. Yenidən yoxlanılır…`);
  scheduleCheck(250);
});
els.prevIssue.addEventListener('click', () => {
  selectIssue(stepIssueIndex(visible(), activeVisible, -1), { openPopover: true });
});
els.nextIssue.addEventListener('click', () => {
  selectIssue(stepIssueIndex(visible(), activeVisible, 1), { openPopover: true });
});

els.popoverFix.addEventListener('click', () => {
  const issue = visible()[activeVisible];
  if (issue) fixActive(issue.replacement);
});
els.popoverIgnore.addEventListener('click', ignoreActive);
els.popoverAdd.addEventListener('click', addActiveToDictionary);
els.popoverClose.addEventListener('click', closePopover);

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!els.popover.hidden) closePopover();
  else if (!els.panel.hidden) els.panelClose.click();
});
document.addEventListener('pointerdown', (event) => {
  if (els.popover.hidden) return;
  if (els.popover.contains(event.target)
    || els.panel.contains(event.target)
    || event.target === els.text
    || els.bubble.contains(event.target)) return;
  closePopover();
});
window.addEventListener('resize', syncBackdrop);

// --- status, restore, first check ---------------------------------------------------

async function loadStatus() {
  if (IS_NATIVE) {
    els.azleks.checked = false;
    els.azleks.disabled = true;
    els.status.textContent = 'Bu cihazda işləyir — server lazım deyil. Lüğət yüklənir…';
    const dict = await loadDictionary();
    els.status.textContent = dict
      ? `Bu cihazda işləyir — ${dict.size.toLocaleString('az')} sözlük lüğət hazırdır, internet lazım deyil`
      : `Lüğət yüklənmədi: ${dictError}. Yazılış yoxlanılmayacaq.`;
    return;
  }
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
    els.status.textContent = 'Serverə qoşulmaq olmadı — yazılış, durğu və üslub bu cihazda yoxlanılır';
    els.azleks.checked = false;
    els.azleks.disabled = true;
  }
}

function restore() {
  try {
    els.text.value = localStorage.getItem(STORAGE_KEY) || '';
    const toggle = localStorage.getItem(TOGGLE_KEY);
    if (toggle !== null) els.azleks.checked = toggle === '1';
    els.grandpa.checked = localStorage.getItem(GRANDPA_KEY) === '1';
    personalWords = new Set(JSON.parse(localStorage.getItem(PERSONAL_KEY) || '[]'));
  } catch { /* private mode etc. — start empty */ }
  document.body.classList.toggle('grandpa', grandpa());
  refreshMeta();
  renderBackdrop(false);
  renderBubble();
  renderMessage();
}

// --- cross-app bubble settings (Android native only) -----------------------
async function refreshBubbleStatus() {
  const plugin = globalThis.Capacitor?.Plugins?.YaziBubble;
  if (!IS_NATIVE || !plugin) return;
  els.bubbleSettings.hidden = false;
  try {
    const status = await plugin.getStatus();
    els.bubbleAccessibilityStatus.textContent = status.accessibility
      ? '✅ açıqdır' : '❌ bağlıdır';
    els.bubbleOverlayStatus.textContent = status.overlay
      ? '✅ açıqdır' : '❌ bağlıdır';
  } catch {
    els.bubbleAccessibilityStatus.textContent = 'bilinmədi';
    els.bubbleOverlayStatus.textContent = 'bilinmədi';
  }
}
els.bubbleAccessibility?.addEventListener('click', () => {
  globalThis.Capacitor?.Plugins?.YaziBubble?.openAccessibilitySettings();
});
els.bubbleOverlay?.addEventListener('click', () => {
  globalThis.Capacitor?.Plugins?.YaziBubble?.openOverlaySettings();
});
els.bubbleRefresh?.addEventListener('click', refreshBubbleStatus);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshBubbleStatus();
});

restore();
loadStatus();
refreshBubbleStatus();
if (els.text.value.trim()) scheduleCheck(300);

// --- PWA: offline shell + install prompt -----------------------------------------
if (IS_NATIVE && 'serviceWorker' in navigator) {
  // The APK already bundles every asset. A service worker here only
  // risks serving the PREVIOUS app version's shell from cache after an
  // update (exactly how offline spelling once appeared "missing"), so
  // unregister any old one and drop its caches.
  navigator.serviceWorker.getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .catch(() => {});
  if ('caches' in window) {
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .catch(() => {});
  }
} else if ('serviceWorker' in navigator
  && (location.protocol === 'https:' || location.hostname === 'localhost'
    || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* shell stays online-only */ });
}

const isInstalled = window.matchMedia?.('(display-mode: standalone)').matches
  || window.navigator.standalone === true;
let deferredInstall = null;

if (!isInstalled) {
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
