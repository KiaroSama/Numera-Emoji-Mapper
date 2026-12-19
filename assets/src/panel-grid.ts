// panel-grid.ts -- the model, the VIRTUAL grid and zoom. Animation gating: panel-motion.ts.
//
// ITEMS is the order and the selection; the DOM is a projection of the rows
// that happen to be near the viewport. This replaced a page that built every
// card up front: with 1 068 cards every drag step re-laid-out the whole grid
// (14-17 ms per pointer move, measured) and a scroll sweep dropped one frame in
// five. The row model here is arithmetic on fixed heights, so a render is a
// binary search plus ~100 node moves, whatever the catalog holds.
//
// panel-actions.ts (loaded after this file) owns the gestures and the network;
// the shared state it needs -- `picked`, `carried`, `cards` -- is declared here.
"use strict";

function requireEl<T extends HTMLElement = HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing panel element #${id}`);
    return node as T;
}

const ITEMS: PanelItem[] = JSON.parse(requireEl("items-data").textContent ?? "[]") as PanelItem[];
const grid = requireEl("grid");
const padTop = requireEl("padTop");
const padBot = requireEl("padBot");
const park = requireEl("park");
const rmQuery = matchMedia("(prefers-reduced-motion: reduce)");
let RM = rmQuery.matches;
const cards = new Map<string, HTMLDivElement>(); // key -> card element, MOUNTED cards only
const picked = new Set<string>(); // selection mode: keys that move together
const carried = new Set<string>(); // keys the drag in progress is moving
let onCountUpdated: (() => void) | null = null;

// ---- geometry ------------------------------------------------------------
// TypeScript owns these numbers and hands them to CSS as variables, rounded
// to whole pixels: the spacer heights are sums of row heights, and a fractional
// row height would drift the window by a pixel per row over a long grid.
// The two heights are the MEASURED natural height of a card at zoom 1 (with
// and without the text rows) plus a pixel; too small clips the key line, too
// large is dead space in every row. Re-measure them after any change to the
// card's CSS: `card.style.height = 'auto'` and read `offsetHeight`.
const BASE = { cardW: 140, cardH: 262, cardHCompact: 190, sepH: 40, gap: 14 };
const BUFFER_ROWS = 3; // rows mounted beyond the viewport, each side (at most)
const COMPACT_BELOW = 0.75; // under this zoom the text rows are dropped
const ZOOM_MIN = 0.4;
const ZOOM_MAX = 2.4;
const ZOOM_STEP = 1.15;
let zoom = 1;
const G = { cols: 1, cardH: BASE.cardH, sepH: BASE.sepH, gap: BASE.gap };
let rows: GridRow[] = []; // {top, h, sep|start,end}
let rowOfItem: (number | undefined)[] = []; // item index -> row index
let displayPos: number[] = []; // included cards only; held cards occupy no slot
let total = 0; // height of every row plus the gaps between them
let gridTop = 0; // document y of the first row
let headerH = 0; // what the sticky header hides at the top
let win = { first: -1, last: -1 };

// ---- preferences ---------------------------------------------------------
// A browser that blocks site data does not hand back null, it THROWS -- and an
// unguarded read at module scope threw before `ANIM_ON` was initialised, took
// the rest of this file with it and left a page of mounted cards with no
// working control on it. A remembered zoom is worth nothing next to that, so
// every read and every write goes through here and falls back to memory for
// the rest of the session.
const memPrefs = new Map<string, string>();
const prefs = {
    get(key: string, dflt: string): string {
        try {
            const v = localStorage.getItem(key);
            if (v !== null) return v;
        } catch {
            const cached = memPrefs.get(key);
            if (cached !== undefined) return cached;
        }
        return dflt;
    },
    set(key: string, val: string): void {
        memPrefs.set(key, val);
        try {
            localStorage.setItem(key, val);
        } catch {}
    },
};

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
}

function previewSources(img: HTMLImageElement, key: string): void {
    const compact = zoom < COMPACT_BELOW;
    // The tiers come from the server (panel_preview.page_tiers), which warms
    // exactly these files before the scroll asks for them.
    const tier = compact ? PREVIEW_TIERS.compact : PREVIEW_TIERS.full;
    const size = compact && devicePixelRatio <= 1 ? tier.size : PREVIEW_TIERS.full.size;
    const fps = tier.fps;
    const wasPlaying = Boolean(img.dataset.anim) && img.getAttribute("src") === img.dataset.anim;
    img.dataset.anim = "/preview/" + key + "?fps=" + fps + "&size=" + size;
    img.dataset.still = "/preview/" + key + "?still=1&size=" + size;
    const want = wasPlaying ? img.dataset.anim : img.dataset.still;
    if (img.getAttribute("src") !== want) img.src = want;
}

function makeThumb(it: PanelItem): HTMLDivElement {
    const box = el("div", "thumb");
    if (ANIM_HOVER && (it.fmt === "animated" || it.fmt === "video")) box.tabIndex = 0;
    const src = "/img/" + encodeURIComponent(it.key);
    if (it.fmt === "video" && !VIDEO_REAL) {
        // By default a video emoji is an animated preview image, decoded off the
        // main thread and inside the animation budget; "Real video" brings back
        // the player below for whoever needs the original file.
        const img = el("img");
        img.decoding = "async";
        img.alt = it.label || "";
        previewSources(img, encodeURIComponent(it.key));
        box.appendChild(img);
    } else if (it.fmt === "video") {
        const v = el("video");
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        // Mount without a source so off-screen cards do not create players.
        // The motion gate decides when this card may play.
        v.preload = "metadata";
        v.dataset.play = "1";
        // No src yet: see videoIO. The URL waits on the element until the card is
        // about to be seen, so a mounted card costs no media player.
        v.dataset.src = src + "#t=0.001";
        v.poster = "/preview/" + encodeURIComponent(it.key) + "?still=1";
        box.appendChild(v);
    } else if (it.fmt === "animated") {
        // An animated WebP, played by the browser itself. This used to be a
        // lottie.js SVG player per card (~704 DOM nodes each) which is what made
        // this panel crawl. One <img> animates on the compositor.
        const img = el("img");
        img.decoding = "async";
        img.alt = it.label || "";
        // Starts as the still. The observer swaps in the animation when the card
        // is in the viewport -- an animated image the browser cannot show still
        // costs its decoded frames (~2.5 MB each here).
        const k = encodeURIComponent(it.key);
        previewSources(img, k);
        box.appendChild(img);
    } else {
        const img = el("img");
        // Not loading=lazy: a card is only built once its row is within half a
        // screen of the viewport, so the window IS the lazy loading, and a browser
        // heuristic on top of it only delayed the buffer rows until they popped.
        img.decoding = "async";
        img.alt = it.label || ""; // property assignment: no attribute injection
        img.src = src;
        box.appendChild(img);
    }
    return box;
}

function makeCard(it: PanelItem): HTMLDivElement {
    // fmt-* drives the colour: static, animated and video are told apart at a
    // glance instead of by reading the badge on every card.
    const card = el(
        "div",
        it.isLogo ? "card logo" : "card fmt-" + it.fmt + " " + (it.included ? "on" : "off"),
    );
    card.dataset.key = it.key;
    if (!it.isLogo) {
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        card.setAttribute("aria-label", it.label || it.emoji || it.key);
    } else {
        card.setAttribute("role", "img");
        card.setAttribute("aria-roledescription", "pack logo");
        card.setAttribute(
            "aria-label",
            typeof it.pack === "number" && it.pack > 0
                ? `Pack ${it.pack} brand logo`
                : "Brand logo, always first",
        );
    }
    // One flex column, not three absolutely-positioned corners: a column cannot
    // overlap by construction. Number first, format under it, per owner request.
    const hdr = el("div", "hdr");
    // Filled by render(), never here: a number written at build time is right
    // exactly once, and wrong from the first drag onwards.
    hdr.appendChild(el("span", "pos", ""));
    hdr.appendChild(el("span", "badge", it.isLogo ? "logo" : it.fmt));
    if (!it.isLogo) hdr.appendChild(el("span", "tick", it.included ? "✓" : "✕"));
    if (!it.isLogo) hdr.appendChild(el("span", "pick"));
    card.appendChild(hdr);
    card.appendChild(makeThumb(it));
    // The glyph the sticker carries. Telegram never shows it -- a custom emoji
    // renders as its picture -- so this grid is the only place it can be checked
    // against the art it is supposed to describe.
    // A compact card shows only its header and thumbnail; the text rows used to
    // be built and hidden with CSS, three nodes per card nobody could see.
    if (zoom < COMPACT_BELOW) return card;
    const gl = el("div", "glyph", it.emoji || "—");
    gl.title = it.emoji
        ? "Glyph carried by this emoji: " + it.emoji
        : "This emoji carries no glyph";
    card.appendChild(gl);
    const lbl = el("div", "lbl", it.label || "");
    // copyId is decided server-side (panel.copy_id_for) so it is unit-tested.
    if (it.copyId) {
        lbl.classList.add("copyable");
        lbl.dataset.copy = it.copyId;
        lbl.title = "Click to copy " + it.copyId;
    } else if (it.label) {
        lbl.title = it.label; // the clamp may have cut it short
    }
    card.appendChild(lbl);
    const sub = el(
        "div",
        "sub",
        it.isLogo ? "always first, not part of the catalog" : it.key.slice(0, 10) + "…",
    );
    // It is the catalog's content key, not anything Telegram issued. People read
    // "a:65e766…" as an emoji id and it is not one -- it is our own hash of the
    // picture, which is what dedup and the media filename are keyed on.
    if (!it.isLogo) sub.title = "Catalog content key (our hash of the picture): " + it.key;
    card.appendChild(sub);
    return card;
}

// ---- pack boundaries -----------------------------------------------------
// Where each pack begins, computed from the INCLUDED items only: an unticked
// card never reaches Telegram, so it cannot push the next emoji into the
// following pack. That is why this is part of every layout and not just of a
// reorder -- untick enough cards and a boundary really does move.
function packStarts(): { starts: PackStart[]; logo: PanelItem | undefined } {
    return packStartsFor(ITEMS, dragKey !== null ? aimedPack : undefined);
}
// The same projection serves the live grid and a proposed drop before it commits.
function packStartsFor(
    items: readonly PanelItem[],
    previewPack?: number | null,
): { starts: PackStart[]; logo: PanelItem | undefined } {
    const logo = items.find((x) => x.isLogo);
    const capacity = PER_SET - (logo ? 1 : 0); // items that fit beside the logo
    // An emoji already live in a pack knows WHICH pack (--with-pack sets it), and
    // then membership decides the boundaries. Capacity arithmetic cannot: two
    // published packs of 95 and 96 are neither of them PER_SET, so counting to
    // capacity finds no seam at all -- which is exactly how two packs came to
    // look like one long list.
    const byMembership = items.some((x) => x.pack != null && x.included);
    const starts: PackStart[] = [];
    let inPack = 0;
    let cur: number | undefined;
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        // The logo IS emoji 0 of its pack, so it OPENS that pack's run. Excluding
        // it here put pack 5's marker one card below its own logo.
        if (byMembership) {
            if (it.included) {
                // Carried cards preview in the aimed pack so cross-pack drags do not
                // split the destination run mid-drag.
                const pk =
                    previewPack !== undefined && carried.has(it.key)
                        ? previewPack
                        : it.pack != null
                          ? it.pack
                          : null;
                if (pk !== null && (!starts.length || pk !== cur)) {
                    starts.push({ index: i, pack: pk });
                    cur = pk;
                }
            }
        } else if (!it.isLogo && it.included) {
            if (inPack === 0) starts.push({ index: i, pack: null });
            inPack++;
            if (inPack >= capacity) inPack = 0;
        }
    }
    return { starts, logo };
}

// ---- the row model -------------------------------------------------------
// Rows are laid out in arithmetic: a separator row before each pack, then
// card rows of `cols` items -- a separator always starts a fresh row, exactly
// as CSS grid places a full-width item. Every offset is an integer.
// A custom property on #grid restyles every card that reads it, and a drag
// relayouts on each step: writing an unchanged value still invalidated them all.
const cssVars = new Map<string, string>();
function setVar(name: string, value: string | number): void {
    const v = String(value);
    if (cssVars.get(name) === v) return;
    cssVars.set(name, v);
    grid.style.setProperty(name, v);
}
// The grid's content width, kept by measure() and a ResizeObserver so that
// layoutRows() -- run on every drag step -- never forces a style read.
let innerW = 0;

function layoutRows(): void {
    const compact = zoom < COMPACT_BELOW;
    const wasCompact = document.body.classList.contains("compact");
    document.body.classList.toggle("compact", compact);
    // Crossing the line changes a card's shape, so the mounted ones are rebuilt --
    // except under a drag, which holds the cards it carries; they catch up on the
    // next zoom.
    if (wasCompact !== compact && dragKey === null) {
        for (const c of [...cards.values()]) {
            const key = c.dataset.key;
            if (!key || !carried.has(key)) unmountCard(c);
        }
    }
    G.gap = Math.round(BASE.gap * zoom);
    G.cardH = Math.round((compact ? BASE.cardHCompact : BASE.cardH) * zoom);
    G.sepH = Math.round(BASE.sepH * zoom);
    G.cols = Math.max(1, Math.floor((innerW + G.gap) / (BASE.cardW * zoom + G.gap)));
    setVar("--cols", G.cols);
    setVar("--gap", G.gap + "px");
    setVar("--cardH", G.cardH + "px");
    setVar("--sepH", G.sepH + "px");
    setVar("--z", zoom);

    const filtered = filtersActive();
    const { starts, logo } = filtered
        ? { starts: [] as PackStart[], logo: undefined }
        : packStarts();
    const sepAt = new Map<number, SepInfo>(); // item index -> the marker that precedes it
    const visible: number[] = [];
    let visibleCount = 0;
    displayPos = new Array<number>(ITEMS.length);
    const logoIdx = logo ? ITEMS.indexOf(logo) : -1;
    const multi = !filtered && starts.length >= 2;
    const emojiByPack = multi ? new Map<number, number>() : null;
    const usedByPack = multi ? new Map<number, number>() : null;
    const hasLogoInPack = multi ? new Set<number>() : null;
    let runIdx = 0;
    let singleSlot = 0;
    for (let i = 0; i < ITEMS.length; i++) {
        const it = ITEMS[i];
        if (!(filtered ? matchesFilters(it) : it.included || it.isLogo)) {
            displayPos[i] = 0;
            continue;
        }
        visible.push(i);
        if (!it.isLogo) visibleCount++;
        if (!multi || !emojiByPack || !usedByPack || !hasLogoInPack) {
            displayPos[i] =
                !filtered && starts.length ? (it.isLogo ? 0 : ++singleSlot) : visible.length;
            continue;
        }
        while (runIdx + 1 < starts.length && i >= starts[runIdx + 1].index) runIdx++;
        const pk = starts[runIdx].pack;
        const packKey = pk != null ? pk : -(runIdx + 1);
        usedByPack.set(packKey, (usedByPack.get(packKey) ?? 0) + 1);
        if (it.isLogo) {
            displayPos[i] = 0;
            hasLogoInPack.add(packKey);
        } else {
            const slot = (emojiByPack.get(packKey) ?? 0) + 1;
            emojiByPack.set(packKey, slot);
            displayPos[i] = slot;
        }
    }
    updateFilterCount(visibleCount);
    // Only when there is more than one -- a single pack needs no divider.
    if (starts.length >= 2) {
        for (let p = 0; p < starts.length; p++) {
            const anchor = p === 0 && logoIdx >= 0 ? logoIdx : starts[p].index;
            const pk = starts[p].pack;
            const packKey = pk != null ? pk : -(p + 1);
            const hasLogo = hasLogoInPack ? hasLogoInPack.has(packKey) : false;
            const used =
                (usedByPack?.get(packKey) ?? 0) + (logo && logo.pack == null && !hasLogo ? 1 : 0);
            const free = Math.max(0, PER_SET - used);
            const over = Math.max(0, used - PER_SET);
            sepAt.set(anchor, {
                run: p,
                title: pk != null ? "Pack " + pk : "Pack " + (p + 1),
                pack: pk,
                from: hasLogo ? 0 : 1,
                to: emojiByPack?.get(packKey) ?? 0,
                used,
                free,
                over,
            });
        }
    }
    seps.length = sepAt.size; // runs that are gone drop their markers
    rows = [];
    rowOfItem = new Array<number | undefined>(ITEMS.length);
    let y = 0;
    let v = 0;
    while (v < visible.length) {
        const i = visible[v];
        const sep = sepAt.get(i);
        if (sep) {
            rows.push({ sep, at: i, top: y, h: G.sepH });
            y += G.sepH + G.gap;
        }
        const indices = [visible[v++]];
        while (v < visible.length && indices.length < G.cols && !sepAt.has(visible[v])) {
            indices.push(visible[v++]);
        }
        rows.push({ start: i, end: indices[indices.length - 1] + 1, indices, top: y, h: G.cardH });
        for (const k of indices) rowOfItem[k] = rows.length - 1;
        y += G.cardH + G.gap;
    }
    total = rows.length ? y - G.gap : 0;
    win = { first: -1, last: -1 }; // the rows changed: the next render must project
}

function measure(): void {
    const r = grid.getBoundingClientRect();
    const cs = getComputedStyle(grid);
    gridTop = r.top + scrollY + parseFloat(cs.paddingTop);
    innerW = grid.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const alert = requireEl("alert");
    const headerEl = document.querySelector<HTMLElement>("header");
    const header = headerEl ? headerEl.offsetHeight : 0;
    alert.style.top = header + "px"; // the banner sticks just under the header
    headerH = header + (alert.classList.contains("show") ? alert.offsetHeight : 0);
}

// First row whose bottom edge is below `y`, and last row whose top is above.
function rowAt(y: number): number {
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].top + rows[mid].h > y) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}
function rowBefore(y: number): number {
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (rows[mid].top < y) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

const seps: HTMLDivElement[] = []; // marker element per RUN, reused across renders
function sepNode(row: SepRow): HTMLDivElement {
    // Indexed by the run, never by the label. Keyed by label, both of the runs a
    // pack opens twice were handed the SAME element -- and one element cannot be
    // in two rows, so the model counted three boundaries and the grid drew two,
    // leaving every row below the collision a marker's height out of place.
    let box = seps[row.sep.run];
    if (!box) {
        box = el("div", "packsep");
        const logo = ITEMS.find((x) => x.isLogo);
        if (logo) {
            const img = document.createElement("img");
            img.src = "/img/" + encodeURIComponent(logo.key);
            img.alt = "";
            box.appendChild(img);
        }
        box.appendChild(el("span", "", ""));
        box.appendChild(el("span", "n", ""));
        seps[row.sep.run] = box;
    }
    const { sep } = row;
    box.dataset.at = String(row.at);
    box.dataset.pack = sep.pack != null ? String(sep.pack) : "";
    const titleSpan = box.querySelector("span");
    if (titleSpan) titleSpan.textContent = sep.title;
    const tail = sep.over > 0 ? `${sep.over} over` : sep.free === 0 ? "full" : `${sep.free} free`;
    if (box.lastChild) box.lastChild.textContent = `${sep.used}/${PER_SET} · ${tail}`;
    box.classList.toggle("full", sep.free === 0 && sep.over === 0);
    box.classList.toggle("over", sep.over > 0);
    return box;
}

function mount(k: number): HTMLDivElement {
    const it = ITEMS[k];
    let c = cards.get(it.key);
    if (!c) {
        c = makeCard(it);
        cards.set(it.key, c);
        for (const n of c.querySelectorAll("img[data-anim],video[data-play]")) {
            if (animIO) animIO.observe(n);
            if (n instanceof HTMLVideoElement && n.dataset.play) {
                if (videoIO) videoIO.observe(n);
                else attachVideo(n, true);
            }
        }
    }
    if (!it.isLogo) {
        const draggable = !filtersActive();
        if (c.draggable !== draggable) c.draggable = draggable;
        const pressed = String(selMode && it.included ? picked.has(it.key) : it.included);
        if (c.getAttribute("aria-pressed") !== pressed) c.setAttribute("aria-pressed", pressed);
    }
    c.classList.toggle("picked", picked.has(it.key));
    c.classList.toggle("drag", carried.has(it.key));
    return c;
}

/** Take a card out of the document and out of `cards`. */
function unmountCard(c: HTMLElement): void {
    const key = c.dataset.key;
    if (key) cards.delete(key);
    for (const n of c.querySelectorAll("img[data-anim],video[data-play]")) {
        if (animIO) animIO.unobserve(n);
        forgetNode(n);
        // A detached <video> keeps its player, and its decoder, until the garbage
        // collector gets round to it. Release it now: fifty-six of them alive at
        // once is what the old page paid for on every load.
        if (n instanceof HTMLVideoElement && n.dataset.play) {
            if (videoIO) videoIO.unobserve(n);
            attachVideo(n, false);
        }
    }
    c.remove();
}

function setSpacer(node: HTMLElement, h: number): void {
    if (h > 0) {
        node.style.height = h + "px";
        node.style.display = "";
    } else node.style.display = "none";
}

/** Project the rows near the viewport into the DOM. Safe to call often. */
function render(): void {
    if (!rows.length) {
        let n: ChildNode | null = padTop.nextSibling;
        while (n && n !== padBot) {
            const s = n;
            n = n.nextSibling;
            retire(s);
        }
        setSpacer(padTop, 0);
        setSpacer(padBot, 0);
        win = { first: -1, last: -1 };
        return;
    }
    // Half a screen of buffer each side: enough that a flick lands on rows that
    // already exist, small enough that a drag step re-lays-out ~100 cards.
    // Capped at BUFFER_ROWS: at 100 % three rows are more than half a screen, so
    // nothing changes there, but at 40 % half a screen was five and more rows of
    // cards each side, all mounted and all decoding their stills.
    const viewTop = scrollY - gridTop;
    const pad = Math.min(innerHeight / 2, BUFFER_ROWS * (G.cardH + G.gap));
    const first = rowAt(viewTop - pad);
    const last = Math.max(first, rowBefore(viewTop + innerHeight + pad));
    // Scrolling within the same rows changes nothing; this runs once per frame
    // while scrolling, so the common case has to cost a binary search and no more.
    if (first === win.first && last === win.last) return;
    win = { first, last };

    const desired: HTMLDivElement[] = [];
    for (let r = first; r <= last; r++) {
        const row = rows[r];
        if (row.sep) desired.push(sepNode(row));
        else for (const k of row.indices) desired.push(mount(k));
    }
    // The spacers are grid rows of their own, so each also costs one gap.
    setSpacer(padTop, first > 0 ? rows[first].top - G.gap : 0);
    const bottom = rows[last].top + rows[last].h;
    setSpacer(padBot, bottom < total ? total - bottom - G.gap : 0);

    // Reconcile: walk the wanted order against what is there and move only
    // what differs. A node already in the document RELOCATES on insertBefore,
    // so a loaded thumbnail, a playing video, a decoded preview all survive.
    let cur: ChildNode | null = padTop.nextSibling;
    for (const n of desired) {
        if (n === cur) {
            cur = cur.nextSibling;
            continue;
        }
        grid.insertBefore(n, cur);
    }
    while (cur && cur !== padBot) {
        const stale = cur;
        cur = cur.nextSibling;
        retire(stale);
    }

    // The grid number is the item's index -- ITEMS *is* the order, so there is
    // no second copy to drift. Only the mounted cards need writing.
    for (let r = first; r <= last; r++) {
        const row = rows[r];
        if (row.sep) continue;
        for (const k of row.indices) {
            const pos = cards.get(ITEMS[k].key)?.firstChild?.firstChild;
            const text = String(displayPos[k]);
            if (pos && pos.textContent !== text) pos.textContent = text;
        }
    }
}

function retire(node: ChildNode): void {
    if (!(node instanceof HTMLElement) || !node.classList.contains("card")) {
        node.remove();
        return;
    }
    // Never unmount a card the drag is carrying: dragend is delivered to the
    // source node, and a removed source leaves the gesture stuck. Park it; the
    // next dragover moves it back to wherever the pointer is.
    const key = node.dataset.key;
    if (key && carried.has(key)) park.appendChild(node);
    else unmountCard(node);
}

/** Model changed (order, selection, zoom, width): recompute rows, re-project. */
function relayout(): void {
    layoutRows();
    render();
}

// ---- zoom ----------------------------------------------------------------
// The item at the top of the screen stays at the top of the screen: zooming
// is for seeing more or less of the same place, not for losing it.
let zoomAnchor = -1; // the item a run of zooms is holding at the top
function firstVisibleIndex(): number {
    if (!rows.length) return -1;
    let r = rowAt(scrollY + headerH - gridTop);
    while (r < rows.length && rows[r].sep) r++;
    if (r >= rows.length) return -1;
    const row = rows[r];
    if (row.sep) return -1;
    // Consecutive zooms hold the SAME item. Reading the top of the screen hands
    // back its ROW's first item, and a changed column count can only move that
    // backwards -- so zooming in and back out ratcheted the grid down one row per
    // step. Scrolling moves the top row off the held item, which drops it.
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
        const img = c.querySelector<HTMLImageElement>("img[data-anim]");
        const key = c.dataset.key;
        if (img && key) previewSources(img, encodeURIComponent(key));
    }
    prefs.set("panelZoom", String(z));
    paintZoom();
    layoutRows();
    // render() BEFORE the scroll: the spacers are what give the document its
    // height, and a browser clamps a scroll against the height it HAS. Scrolling
    // first meant zooming in at the bottom of a thousand cards was clamped
    // against the old, shorter document and landed two hundred cards early.
    // measure() after it, because the header and the banner decide how much of
    // the top the anchor has to clear.
    render();
    measure();
    if (anchor >= 0) {
        const anchorRow = rowOfItem[anchor];
        if (anchorRow !== undefined) scrollTo(0, gridTop + rows[anchorRow].top - headerH);
    }
    render();
}
function paintZoom(): void {
    // .value, not .textContent -- zoomReset is a typeable <input> now (an exact
    // percentage was the one thing the +/- buttons and Ctrl+wheel could not
    // give), and .textContent on an <input> silently does nothing at all.
    requireEl<HTMLInputElement>("zoomReset").value = Math.round(zoom * 100) + "%";
}
function loadZoom(): void {
    // `|| 1` covers a stored value that is not a number at all: NaN would clamp
    // to ZOOM_MIN and the panel would open at 40 % for good.
    const z = parseFloat(prefs.get("panelZoom", "1")) || 1;
    zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
    paintZoom();
}
requireEl("zoomIn").onclick = () => setZoom(zoom * ZOOM_STEP);
requireEl("zoomOut").onclick = () => setZoom(zoom / ZOOM_STEP);
// Typing a value, Enter to reset (dblclick) and Ctrl+0 all live in
// panel-holding.ts -- a plain click has to leave the caret alone now that
// this is a text field, not a button.
// Ctrl+wheel is the browser's own page zoom; this takes it over for the grid,
// which is what anyone rolling the wheel with Ctrl held over a grid means.
// passive:false is what allows preventDefault to stop the browser zoom.
addEventListener(
    "wheel",
    (e: WheelEvent) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        setZoom(e.deltaY < 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP);
    },
    { passive: false },
);
addEventListener("keydown", (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setZoom(zoom * ZOOM_STEP);
    } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setZoom(zoom / ZOOM_STEP);
    } else if (e.key === "0") {
        e.preventDefault();
        setZoom(1);
    }
});

// ---- scrolling and resizing ---------------------------------------------
// One render per frame at most, however many scroll events arrive.
let scrollRaf: number | null = null;
function scheduleRender(): void {
    if (scrollRaf !== null) return;
    scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        render();
    });
}
addEventListener("resize", () => {
    measure();
    relayout();
});
// Only the grid's width can change the column count (its padding is fixed CSS),
// and only the header -- holding tray included -- moves the grid's top.
// Started by the boot block: an observer fires on its first layout, which can
// land before the later scripts that render() depends on have loaded.
function observeLayout(): void {
    if (!window.ResizeObserver) return;
    new ResizeObserver((es) => {
        const w = es[es.length - 1].contentRect.width;
        if (w !== innerW) {
            innerW = w;
            relayout();
        }
    }).observe(grid);
    const headerEl = document.querySelector("header");
    if (headerEl)
        new ResizeObserver(() => {
            measure();
            render();
        }).observe(headerEl);
}

// ---- counters and per-card state ----------------------------------------
function updateCount(): void {
    // The logo ships in every set, so it counts. It is not toggleable, hence
    // always included.
    const logo = ITEMS.filter((x) => x.isLogo).length;
    const real = ITEMS.filter((x) => !x.isLogo);
    const included = real.filter((x) => x.included).length + logo;
    // Never silent: a grid that quietly drops 200 emoji is indistinguishable
    // from one that lost them.
    const note = document.getElementById("hiddenNote");
    if (note) {
        note.textContent = HIDDEN
            ? `· ${HIDDEN} in finished packs (hidden — numera-emoji panel --all shows them)`
            : "";
    }
    const stale = document.getElementById("staleNote");
    if (stale) {
        stale.textContent = STALE
            ? `· catalog busy (a publish may be running) — showing the view from ${STALE} UTC; reload later`
            : "";
    }
    requireEl("selCount").textContent = String(included);
    requireEl("totCount").textContent = String(real.length + logo);
    // The number of packs is the number of runs the GRID draws, read from the
    // same function that draws them. Dividing the total by PER_SET counted the
    // logo ONCE for the whole selection, but every pack is led by one and so
    // holds one emoji fewer: 399 emoji plus a logo was reported as two packs
    // while the grid beneath it was already drawing three.
    const packs = Math.max(1, packStarts().starts.length);
    const perPack = PER_SET - (logo ? 1 : 0);
    const chosen = included - logo;
    const warn = requireEl("capWarn");
    if (packs > 1) {
        // Membership is not capacity: this page cannot see how full a published
        // pack already is, and build_collection can be asked for mixed or
        // per-format packs. Call it an estimate rather than print a number that
        // is only sometimes right.
        warn.textContent = ITEMS.some((x) => x.pack != null && x.included)
            ? `· spans ${packs} packs (estimate: this grid cannot see how full the ` +
              `live packs already are)`
            : `· ${chosen} emoji, ${perPack} per set` +
              (logo ? " beside the logo" : "") +
              `, so this publishes as ${packs} packs` +
              (logo ? " (each led by the logo)" : "");
        warn.style.display = "";
    } else {
        warn.style.display = "none";
    }
    onCountUpdated?.();
}
// In-place update of a MOUNTED card; an unmounted one is rebuilt from ITEMS
// when its row comes back, so it needs nothing.
function setCard(it: PanelItem): void {
    const el2 = cards.get(it.key);
    if (!el2) return;
    el2.classList.toggle("on", it.included);
    el2.classList.toggle("off", !it.included);
    const tick = el2.querySelector(".tick");
    if (tick) tick.textContent = it.included ? "✓" : "✕";
}
