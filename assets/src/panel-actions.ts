// panel-actions.ts -- selection gestures, toolbar, copy/toast and the boot block.
// Save queues live in panel-save.js, drag in panel-drag.js, history in panel-holding.js.
// Loaded after
// panel-grid.js, which owns ITEMS, the row model and the mounted cards.
'use strict';

let lastClickKey: string | null = null;
let onPickChanged: ((key: string, on: boolean) => void) | null = null;

function setAll(fn: (item: PanelItem) => boolean): void {
    remember();
    setIncludedMany(ITEMS.filter(it => !it.isLogo).map(it => [it, fn(it)]));
    // relayout() too, not just the counter: unticking moves the pack splits.
    relayout();
    updateCount();
    markSelDirty();
}

// Reduced motion and Hover only previews share the gate in panel-motion.js.

// --- Selection mode ------------------------------------------------------
// Arranging a 200-card pack one emoji at a time is the slow part, so a run can
// be picked and carried in one gesture. It is a MODE rather than a modifier
// because the two things a card can be in -- shipped, and moving -- are
// different questions, and a chord that answers both is a chord that answers
// the wrong one by accident.
let selMode = false;

function markPicked(key: string, on: boolean): void {
    if (on) picked.add(key);
    else picked.delete(key);
    const node = cards.get(key); // unmounted cards pick up the class on mount
    if (node) {
        node.classList.toggle('picked', on);
        if (selMode) node.setAttribute('aria-pressed', String(on));
    }
    onPickChanged?.(key, on);
}
function clearPicked(): void {
    for (const k of [...picked]) markPicked(k, false);
    paintSelLabel();
}
function pickAll(): void {
    remember();
    for (const it of ITEMS) if (!it.isLogo && it.included) markPicked(it.key, true);
    paintSelLabel();
}
function invertPicked(): void {
    remember();
    for (const it of ITEMS) if (!it.isLogo && it.included) markPicked(it.key, !picked.has(it.key));
    paintSelLabel();
}
// ---- zoom & keyboard shortcuts -------------------------------------------
let zoomAnchor = -1;
function firstVisibleIndex(): number {
    if (!rows.length) return -1;
    let r = rowAt(scrollY + headerH - gridTop);
    while (r < rows.length && rows[r].sep) r++;
    if (r >= rows.length) return -1;
    const row = rows[r];
    if (row.sep) return -1;
    if (row.indices.includes(zoomAnchor)) return zoomAnchor;
    return row.start;
}
function setZoom(z: number): void {
    z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    if (z === zoom) return;
    remember();
    const anchor = firstVisibleIndex();
    zoomAnchor = anchor;
    zoom = z;
    for (const c of cards.values()) {
        const img = c.querySelector<HTMLImageElement>('img[data-anim]');
        const key = c.dataset.key;
        if (img && key) previewSources(img, encodeURIComponent(key));
    }
    prefs.set('panelZoom', String(z));
    paintZoom();
    layoutRows();
    render();
    measure();
    if (anchor >= 0) {
        const anchorRow = rowOfItem[anchor];
        if (anchorRow !== undefined) scrollTo(0, gridTop + rows[anchorRow].top - headerH);
    }
    render();
}
function paintZoom(): void {
    requireEl<HTMLInputElement>('zoomReset').value = Math.round(zoom * 100) + '%';
}
function loadZoom(): void {
    const z = parseFloat(prefs.get('panelZoom', '1')) || 1;
    zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    paintZoom();
}
requireEl('zoomIn').onclick = () => setZoom(zoom * ZOOM_STEP);
requireEl('zoomOut').onclick = () => setZoom(zoom / ZOOM_STEP);
addEventListener(
    'wheel',
    (e: WheelEvent) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        setZoom(e.deltaY < 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP);
    },
    { passive: false },
);
addEventListener('keydown', (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setZoom(zoom * ZOOM_STEP);
    } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoom(zoom / ZOOM_STEP);
    } else if (e.key === '0') {
        e.preventDefault();
        setZoom(1);
    } else if (!e.shiftKey && e.key.toLowerCase() === 'd') {
        const target = e.target;
        if (
            target instanceof Element &&
            target.closest('input, textarea, select, [contenteditable]')
        )
            return;
        e.preventDefault();
        if (selMode) {
            remember();
            clearPicked();
            toast('Cleared picked emoji (Ctrl+D)');
        } else {
            setAll(() => false);
            toast('Deselected all emoji (Ctrl+D)');
        }
    }
});

const zoomInput = requireEl<HTMLInputElement>('zoomReset');
function applyZoomInput(): void {
    const n = Number(zoomInput.value.replace(/%$/, '').trim());
    if (Number.isFinite(n) && n > 0) setZoom(n / 100);
    paintZoom();
    zoomInput.blur();
}
zoomInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        applyZoomInput();
    } else if (e.key === 'Escape') {
        e.preventDefault();
        paintZoom();
        zoomInput.blur();
    }
});
zoomInput.addEventListener('blur', applyZoomInput);
zoomInput.addEventListener('focus', () => zoomInput.select());
zoomInput.addEventListener('dblclick', () => setZoom(1));
function paintSelLabel(): void {
    requireEl('selLabel').textContent = !selMode
        ? 'Selection: Off'
        : picked.size
          ? 'Selection: ' + picked.size + ' picked'
          : 'Selection: On';
}
requireEl('selmode').addEventListener('click', () => {
    remember();
    selMode = !selMode;
    document.body.classList.toggle('selmode', selMode);
    requireEl('selmode').setAttribute('aria-pressed', selMode ? 'true' : 'false');
    // Leaving the mode drops the picks: a hidden selection that still moves cards
    // on the next drag is the worst version of this feature.
    if (!selMode) clearPicked();
    else paintSelLabel();
    relayout();
});

// Drag ACROSS the pick boxes to take a run. Pointer events, not HTML5 drag:
// the card's own draggable is what carries the set, and one element cannot do
// both gestures. Starting on the box is what tells them apart.
let paintFrom: number | null = null;
let paintTo: boolean | null = null;
let strokeBase: Set<string> | null = null; // what was picked BEFORE this stroke
let strokeSpan: number[] = []; // indices this stroke is currently claiming
let lastPick: string | null = null; // a key survives reorders, unlike a remembered index
grid.addEventListener('pointerdown', (e: PointerEvent) => {
    if (!selMode || !(e.target instanceof Element)) return;
    const box = e.target.closest<HTMLElement>('.pick');
    if (!box) return;
    const card = box.closest<HTMLElement>('.card');
    const key = card?.dataset.key;
    if (!key) return;
    const i = indexOfKey(key);
    if (i < 0 || ITEMS[i].isLogo || !ITEMS[i].included) return;
    e.preventDefault();
    if (filtersActive()) {
        pickCardAt(i, false);
        return;
    }
    remember();
    const anchor = ITEMS.findIndex(x => x.key === lastPick && x.included);
    paintFrom = e.shiftKey && anchor >= 0 ? anchor : i;
    if (!e.shiftKey || anchor < 0) lastPick = ITEMS[i].key;
    paintTo = !picked.has(ITEMS[i].key); // the whole stroke does what the first box did
    // The stroke is re-applied from this baseline on every move, so dragging BACK
    // shrinks the run instead of leaving whatever the pointer already passed.
    strokeBase = new Set(picked);
    strokeSpan = [];
    applyStroke(i);
    try {
        box.setPointerCapture(e.pointerId);
    } catch {}
});
grid.addEventListener('pointermove', (e: PointerEvent) => {
    if (paintFrom === null || filtersActive()) return;
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const card = under?.closest<HTMLElement>('.card');
    const key = card?.dataset.key;
    if (!key) return;
    const j = indexOfKey(key);
    if (j < 0) return;
    applyStroke(j);
});

function applyStroke(j: number): void {
    if (paintFrom === null || paintTo === null || strokeBase === null) return;
    const [a, b] = [Math.min(paintFrom, j), Math.max(paintFrom, j)];
    const span: number[] = [];
    for (let k = a; k <= b; k++) {
        if (!ITEMS[k].isLogo && ITEMS[k].included) span.push(k);
    }
    const now = new Set(span);
    const was = new Set(strokeSpan);
    for (const k of strokeSpan) {
        // released by dragging back
        if (!now.has(k)) markPicked(ITEMS[k].key, strokeBase.has(ITEMS[k].key));
    }
    // Only the keys that just entered: re-marking the whole span on every
    // pointer move made a long stroke quadratic.
    for (const k of span) if (!was.has(k)) markPicked(ITEMS[k].key, paintTo);
    strokeSpan = span;
    paintSelLabel();
}
for (const ev of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(ev, () => {
        paintFrom = null;
    });
}

/** Toggle one card, with Shift taking the range from the last pick.
 *
 *  A CLICK, and on the whole card. That is safe next to the card's own drag
 *  because a drag emits dragstart/drop/dragend and no click at all -- measured
 *  for the tray in feature 002, and a grid card is the same kind of draggable
 *  element. The span rule is `applyStroke`'s: the logo and anything that does
 *  not ship are skipped, so the two ways of selecting cannot disagree. */
function pickCardAt(i: number, shift: boolean): void {
    remember();
    const anchor = ITEMS.findIndex(x => x.key === lastPick && x.included);
    const on = !picked.has(ITEMS[i].key);
    const [a, b] = shift && anchor >= 0 ? [Math.min(anchor, i), Math.max(anchor, i)] : [i, i];
    for (let k = a; k <= b; k++) {
        if (!ITEMS[k].isLogo && ITEMS[k].included) markPicked(ITEMS[k].key, on);
    }
    if (!shift || anchor < 0) lastPick = ITEMS[i].key;
    paintSelLabel();
}

grid.addEventListener('click', (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    // Copying must not also toggle the card: the label sits inside it, so this
    // has to run first and stop there.
    const cp = e.target.closest<HTMLElement>('.copyable');
    if (cp) {
        e.stopPropagation();
        void copyText(cp.dataset.copy ?? '');
        return;
    }
    const card = e.target.closest<HTMLElement>('.card');
    if (!card) return;
    // The pick box already toggled on pointerdown.
    if (selMode && e.target.closest('.pick')) return;
    const key = card.dataset.key;
    if (key) toggleGridCard(key, e.shiftKey);
});

function toggleGridCard(key: string, shift: boolean): void {
    const i = indexOfKey(key);
    if (i < 0 || ITEMS[i].isLogo) return;
    // A filtered range would include items the operator cannot see.
    const range = shift && !filtersActive();
    if (selMode && ITEMS[i].included) {
        pickCardAt(i, range);
        return;
    }
    remember();
    const anchor =
        range && lastClickKey !== null ? ITEMS.findIndex(x => x.key === lastClickKey) : -1;
    if (anchor >= 0) {
        const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
        const val = !ITEMS[i].included;
        for (let k = a; k <= b; k++) {
            if (ITEMS[k].isLogo) continue;
            setIncluded(ITEMS[k], val);
        }
    } else {
        setIncluded(ITEMS[i], !ITEMS[i].included);
    }
    lastClickKey = ITEMS[i].key;
    relayout();
    updateCount();
    markSelDirty();
}

// Plain document scrolling, NOT scrollIntoView. scrollIntoView aligns the
// element with the top of the VIEWPORT, which is behind the sticky header, so
// "Top" stopped one header short and hid the Pack 1 marker; the same alignment
// rule cut the bottom short. The document ends where the last row does -- the
// bottom spacer sees to that -- and the header floats above it.
requireEl('top').onclick = () => window.scrollTo({ top: 0 });
requireEl('bot').onclick = () => window.scrollTo({ top: document.documentElement.scrollHeight });
requireEl('all').onclick = () => (selMode ? pickAll() : setAll(() => true));
requireEl('none').onclick = () => {
    if (selMode) {
        remember();
        clearPicked();
    } else setAll(() => false);
};
requireEl('inv').onclick = () => (selMode ? invertPicked() : setAll(x => !x.included));
requireEl('anim').onclick = () => {
    remember();
    ANIM_ON = !ANIM_ON;
    prefs.set('animOn', ANIM_ON ? '1' : '0');
    applyAnim();
};
// Preview backdrop switcher: direct presets, custom color, and cycling button.
const BGS: readonly Backdrop[] = ['checker', 'black', 'white', 'gray', 'light', 'dark', 'custom'];
const CYCLE_BGS: readonly Backdrop[] = ['checker', 'light', 'dark', 'gray'];
const BGLABEL: Record<Backdrop, string> = {
    checker: 'Checker',
    black: 'Black',
    white: 'White',
    gray: 'Gray',
    light: 'Light',
    dark: 'Dark',
    custom: 'Custom',
};
const bgCustomInput = document.getElementById('bgCustom') as HTMLInputElement | null;
const bgPresetBtns = document.querySelectorAll<HTMLButtonElement>('button[data-bg]');
function isBackdrop(value: string): value is Backdrop {
    return (
        value === 'checker' ||
        value === 'black' ||
        value === 'white' ||
        value === 'gray' ||
        value === 'light' ||
        value === 'dark' ||
        value === 'custom'
    );
}
function sanitizeHex(value: string): string {
    return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : '#1e293b';
}
function applyCustomBgColor(hex: string): void {
    const clean = sanitizeHex(hex);
    document.documentElement.style.setProperty('--thumb-custom-bg', clean);
    if (bgCustomInput && bgCustomInput.value.toLowerCase() !== clean) bgCustomInput.value = clean;
    prefs.set('emojiBgCustom', clean);
}
function applyBg(b: string): void {
    const backdrop: Backdrop = isBackdrop(b) ? b : 'checker';
    BGS.forEach(x => document.body.classList.remove('bg-' + x));
    document.body.classList.add('bg-' + backdrop);
    if (backdrop === 'custom') applyCustomBgColor(prefs.get('emojiBgCustom', '#1e293b'));
    requireEl('bg').textContent = 'Backdrop: ' + BGLABEL[backdrop];
    for (const btn of bgPresetBtns) {
        btn.setAttribute('aria-pressed', String(btn.dataset.bg === backdrop));
    }
    prefs.set('emojiBg', backdrop);
}
requireEl('bg').onclick = () => {
    remember();
    const cur = BGS.find(x => document.body.classList.contains('bg-' + x)) ?? 'checker';
    const idx = CYCLE_BGS.indexOf(cur);
    applyBg(idx >= 0 ? CYCLE_BGS[(idx + 1) % CYCLE_BGS.length] : 'checker');
};
for (const btn of bgPresetBtns) {
    btn.addEventListener('click', () => {
        const val = btn.dataset.bg;
        if (val && isBackdrop(val)) {
            remember();
            applyBg(val);
        }
    });
}
if (bgCustomInput) {
    bgCustomInput.addEventListener('input', () => {
        applyCustomBgColor(bgCustomInput.value);
        applyBg('custom');
    });
}
async function copyText(text: string): Promise<void> {
    if (!text) return;
    // The panel is served from a loopback host, which IS a secure context, so
    // the async clipboard API is normally available. It still REJECTS in real
    // situations -- "Document is not focused" is the one this hit in testing --
    // so a rejection falls through to execCommand rather than giving up.
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            toast('Copied ' + text);
            return;
        } catch {
            /* fall through */
        }
    }
    let ok = false;
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-1000px';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
        ta.remove();
    } catch {
        ok = false;
    }
    // Never claim a copy that did not happen: the user would paste whatever was
    // on the clipboard before and not know why it was wrong.
    toast(ok ? 'Copied ' + text : 'Could not copy — select and copy manually');
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string): void {
    const t = requireEl('toast');
    t.textContent = msg;
    if (toastTimer !== undefined) clearTimeout(toastTimer);
    t.classList.add('show');
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function bootPanel(): void {
    applyCustomBgColor(prefs.get('emojiBgCustom', '#1e293b'));
    applyBg(prefs.get('emojiBg', 'checker'));
    loadZoom();
    measure();
    relayout();
    updateCount();
    markSelDirty();
    applyAnim();
    observeLayout();
    savedSnapshot = snapshot();
}
