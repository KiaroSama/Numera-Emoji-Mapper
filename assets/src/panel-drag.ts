// panel-drag.ts -- drag & drop reordering and edge auto-scroll while dragging.
// Loaded after panel-save.js (a drop queues the order through saveOrder).

// --- Drag & drop reordering (sets the publish order) --------------------
// The MODEL is edited as you drag: every dragover that changes the target
// moves the carried items inside ITEMS and re-projects the grid, so what you
// see IS where they land. The drop only records the result; a cancel puts the
// order taken at dragstart back. There is no index arithmetic at drop time --
// the old scheme measured a `to` before the removal and landed one slot off
// in one direction -- and nothing for a preview and a commit to disagree
// about, because the grid is never anything but ITEMS drawn.
let dragKey: string | null = null;
let dragSnap: PanelSnapshot | null = null; // the order at dragstart: history on commit, restore on cancel
let aimedPack: number | null | undefined;
let dragPackCounts: Map<number, number> | null = null;
let dragLogoPacks: Set<number> | null = null;
let lastFlipKey: string | null = null;
let lastFlipAfter = false;
let lastFlipAt = 0;
let lastPointerX = 0;
let lastPointerY = 0;
let dropMarkEl: HTMLElement | null = null;
const HYST_MS = 75;
const HYST_PX = 8;

function clearDropMark(): void {
    if (dropMarkEl) {
        dropMarkEl.classList.remove('drop-before', 'drop-after');
        dropMarkEl = null;
    }
}
function markDropCard(card: HTMLElement | null, after: boolean): void {
    if (
        dropMarkEl === card &&
        (!card || card.classList.contains(after ? 'drop-after' : 'drop-before'))
    ) {
        return;
    }
    clearDropMark();
    if (card) {
        card.classList.add(after ? 'drop-after' : 'drop-before');
        dropMarkEl = card;
    }
}
function rebuildDragCounts(): void {
    const counts = new Map<number, number>();
    const logos = new Set<number>();
    const moving = holdDragKeys ?? carried;
    for (const it of ITEMS) {
        if (it.isLogo) {
            if (typeof it.pack === 'number' && it.pack > 0) logos.add(it.pack);
            continue;
        }
        if (moving.has(it.key) || !it.included) continue;
        if (typeof it.pack === 'number' && it.pack > 0) {
            counts.set(it.pack, (counts.get(it.pack) ?? 0) + 1);
        }
    }
    dragPackCounts = counts;
    dragLogoPacks = logos;
}

/** Record the run under the pointer and optionally live-move carried cards. */
function aimAt(j: number, slot: number | undefined = undefined): void {
    const prevAim = aimedPack;
    aimedPack = runPackAt(j + 1, carried);
    if (slot !== undefined) {
        const before = ITEMS.slice();
        moveCarried(slot);
        if (aimedPack !== prevAim && before.every((x, i) => x === ITEMS[i])) relayout();
    }
    updateDragTarget();
}

const dragTarget = requireEl('dragTarget');
function updateDragTarget(): void {
    let label = 'Drop -> Unstamped';
    if (typeof aimedPack === 'number') {
        const pack = aimedPack;
        const keys = holdDragKeys ?? carried;
        let movingIn = 0;
        for (const k of keys) {
            const idx = indexOfKey(k);
            const it = idx >= 0 ? ITEMS[idx] : undefined;
            if (it && !it.isLogo && (it.included || holdDragKeys?.has(k))) movingIn++;
        }
        if (!dragPackCounts) rebuildDragCounts();
        const used =
            (dragPackCounts?.get(pack) ?? 0) +
            movingIn +
            Number(dragLogoPacks?.has(pack) || ITEMS.some(it => it.isLogo && it.pack == null));
        label = `Drop -> Pack ${pack} (${used}/${PER_SET})`;
    }
    if (dragTarget.textContent !== label) dragTarget.textContent = label;
    dragTarget.hidden = false;
}
function clearDragTarget(): void {
    dragTarget.textContent = '';
    dragTarget.hidden = true;
}

function nearestCardForGap(
    x: number,
    y: number,
): { card: HTMLElement; key: string; j: number; after: boolean } | null {
    let best: { card: HTMLElement; key: string; j: number; after: boolean; dist: number } | null =
        null;
    for (const [k, node] of cards) {
        if (carried.has(k)) continue;
        const r = node.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const dy = Math.abs(y - cy);
        const dx = Math.abs(x - cx);
        const dist = dy * 2.5 + dx;
        if (!best || dist < best.dist) {
            const j = indexOfKey(k);
            if (j >= 0) best = { card: node, key: k, j, after: x > cx, dist };
        }
    }
    return best;
}

grid.addEventListener('dragstart', (e: DragEvent) => {
    const card = e.target instanceof Element ? e.target.closest<HTMLElement>('.card') : null;
    if (!card || filtersActive()) {
        e.preventDefault();
        return;
    }
    const key = card.dataset.key;
    const it = key ? ITEMS[indexOfKey(key)] : undefined;
    if (!key || !it || it.isLogo) {
        e.preventDefault();
        return;
    } // logo is fixed first
    dragKey = key;
    dragSnap = snapshot();
    aimedPack = undefined; // nothing aimed at yet in THIS drag
    lastFlipKey = null;
    lastFlipAt = 0;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    // Dragging a PICKED card carries the whole set; dragging an unpicked one is
    // the single-card gesture that has always been here, untouched.
    carried.clear();
    const keys =
        selMode && picked.has(dragKey)
            ? ITEMS.filter(x => picked.has(x.key) && !x.isLogo).map(x => x.key)
            : [dragKey];
    for (const k of keys) {
        carried.add(k);
        const n = cards.get(k);
        if (n) n.classList.add('drag');
    }
    rebuildDragCounts();
    if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try {
            e.dataTransfer.setData('text/plain', dragKey);
        } catch {}
    }
});

grid.addEventListener('dragover', (e: DragEvent) => {
    if (dragKey === null) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const target = e.target instanceof Element ? e.target : null;
    const sep = target?.closest<HTMLElement>('.packsep');
    if (sep && sep.dataset.at) {
        const at = Number(sep.dataset.at);
        if (Number.isSafeInteger(at) && at >= 0 && at < ITEMS.length) {
            clearDropMark();
            aimAt(at, ITEMS[at].isLogo ? at + 1 : at);
        }
        return;
    }
    let card = target?.closest<HTMLElement>('.card') ?? null;
    let key = card?.dataset.key;
    let after: boolean;
    let j: number;
    if (!card || !key) {
        const hit = nearestCardForGap(e.clientX, e.clientY);
        if (!hit) return;
        card = hit.card;
        key = hit.key;
        j = hit.j;
        after = hit.after;
    } else {
        if (carried.has(key)) return;
        j = indexOfKey(key);
        if (j < 0) return;
        const r = card.getBoundingClientRect();
        const rel = r.width > 0 ? (e.clientX - r.left) / r.width : 0.5;
        after = rel > 0.5;
        // Inner deadband + short cooldown stops oscillation after live reorder.
        if (key === lastFlipKey && after !== lastFlipAfter) {
            const moved = Math.hypot(e.clientX - lastPointerX, e.clientY - lastPointerY);
            const now = performance.now();
            if ((rel > 0.3 && rel < 0.7) || (moved < HYST_PX && now - lastFlipAt < HYST_MS)) {
                after = lastFlipAfter;
            }
        }
    }
    if (ITEMS[j].isLogo) {
        if (ITEMS[j].pack != null) {
            markDropCard(card, true);
            aimAt(j, j + 1);
            return;
        }
        aimedPack = null;
        clearDropMark();
        clearDragTarget();
        return;
    }
    lastFlipKey = key;
    lastFlipAfter = after;
    lastFlipAt = performance.now();
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    markDropCard(card, after);
    aimAt(j, after ? j + 1 : j);
});

/** Put the carried run in front of the item now at `slot`, keeping its own
 *  internal order however far it travels. No-op when it is already there. */
function moveCarried(slot: number): void {
    const moving: PanelItem[] = [];
    const rest: PanelItem[] = [];
    let at = slot;
    for (let i = 0; i < ITEMS.length; i++) {
        const it = ITEMS[i];
        if (carried.has(it.key)) {
            moving.push(it);
            if (i < slot) at--;
        } else rest.push(it);
    }
    const next = rest.slice(0, at).concat(moving, rest.slice(at));
    if (next.every((x, i) => x === ITEMS[i])) return;
    ITEMS.length = 0;
    ITEMS.push(...next);
    relayout();
}

grid.addEventListener('drop', (e: DragEvent) => {
    if (dragKey === null) return;
    e.preventDefault();
    stopEdgeScroll();
    if (!acceptDrop()) {
        endDrag(false);
        return;
    }
    commitDrag();
    endDrag(true);
});
grid.addEventListener('dragend', () => endDrag(false));

/** Keep what the drag left in ITEMS: record where it started, save. */
function commitDrag(): void {
    if (!dragSnap) return;
    const order = ITEMS.map(x => x.key);
    // Pack stamps count as a change too. Comparing the order alone meant a drop
    // that carried a card ACROSS a pack boundary without reordering anything left
    // no history entry, so the owner could not undo it.
    const packs = JSON.stringify(ITEMS.filter(x => x.pack != null).map(x => [x.key, x.pack]));
    if (
        order.every((k, i) => k === dragSnap?.order[i]) &&
        selSig(ITEMS.filter(x => x.included).map(x => x.key)) === selSig(dragSnap.included) &&
        packs === JSON.stringify(dragSnap.packs)
    )
        return;
    remember(dragSnap);
    logUI('reorder', { count: carried.size });
    saveOrder();
}

function endDrag(committed: boolean): void {
    // A cancelled drag has to put the order back: the model moved with the
    // pointer, so leaving it would make the grid disagree with what was saved.
    if (!committed && dragKey !== null && dragSnap !== null) {
        applySnapshot(dragSnap, false);
    }
    for (const k of carried) {
        const n = cards.get(k);
        if (n) n.classList.remove('drag');
    }
    carried.clear();
    dragKey = null;
    dragSnap = null;
    aimedPack = undefined;
    dragPackCounts = null;
    dragLogoPacks = null;
    lastFlipKey = null;
    clearDropMark();
    clearDragTarget();
    // The tray refuses to re-render while a drag is in progress, and the drop
    // (which moves a held emoji back into the grid) runs BEFORE this point -- so
    // without this the card stayed in the tray after it had landed in a pack.
    renderHolding();
    stopEdgeScroll();
    // Anything still parked is outside the window now that nothing carries it.
    while (park.firstElementChild) unmountCard(park.firstElementChild as HTMLElement);
    if (videoRebuildPending) rebuildVideoCards(); // a Real video switch made mid-drag
}

// --- Auto-scroll while dragging near an edge ----------------------------
// Without this the drag is trapped in the current viewport: with 200 cards
// there is no way to carry #200 up to #10, because the page will not follow
// the pointer. Speed rises the deeper into the edge band you go, so a nudge
// creeps and a hard push travels.
const EDGE_BAND = 100; // px from the top/bottom edge where scrolling starts
const EDGE_MAX = 42; // px per frame at the very edge
let edgeSpeed = 0;
let edgeFrame: number | null = null;

function edgeScroll(y: number): void {
    const header = document.querySelector('header');
    const topBand = header ? header.getBoundingClientRect().bottom + 90 : EDGE_BAND;
    const over = topBand - y; // >0 once near or over the sticky header
    const under = y - (innerHeight - EDGE_BAND); // >0 once inside the bottom band
    const depth = over > 0 ? -over : under > 0 ? under : 0;
    const band = over > 0 ? Math.max(EDGE_BAND, topBand) : EDGE_BAND;
    edgeSpeed = Math.max(-EDGE_MAX, Math.min(EDGE_MAX, Math.round((depth / band) * EDGE_MAX)));
    if (edgeSpeed && edgeFrame === null) stepEdge();
}

function stepEdge(): void {
    edgeFrame = requestAnimationFrame(() => {
        edgeFrame = null;
        // Guarded on dragKey as well: a drag that ends outside the window never
        // fires drop, and an unguarded loop would scroll the page forever.
        if (dragKey === null || !edgeSpeed) return;
        scrollBy(0, edgeSpeed);
        stepEdge();
    });
}

function stopEdgeScroll(): void {
    edgeSpeed = 0;
    if (edgeFrame !== null) {
        cancelAnimationFrame(edgeFrame);
        edgeFrame = null;
    }
}

function assignedPacks(items: readonly PanelItem[] = ITEMS): Map<string, PackRef> {
    const starts = packStartsFor(items).starts;
    const result = new Map<string, PackRef>();
    let run = 0;
    for (let i = 0; i < items.length; i++) {
        while (run + 1 < starts.length && starts[run + 1].index <= i) run++;
        result.set(items[i].key, items[i].pack ?? starts[run]?.pack ?? `new:${run}`);
    }
    return result;
}

function countsByPack(
    items: readonly PanelItem[],
    assignments: Map<string, PackRef> = assignedPacks(items),
): Map<PackRef, number> {
    const counts = new Map<PackRef, number>();
    for (const it of items) {
        if (!it.included || it.isLogo) continue;
        const pack = assignments.get(it.key) ?? null;
        counts.set(pack, (counts.get(pack) ?? 0) + 1);
    }
    return counts;
}

/** The pack of the run a card at `index` has landed in, ignoring carried cards. */
function runPackAt(index: number, ignore?: ReadonlySet<string>): number | null {
    const settled = (i: number): number | null => {
        const it = ITEMS[i];
        if (!it || (ignore && ignore.has(it.key))) return null;
        if (!it.included && !it.isLogo) return null;
        return it.pack ?? null;
    };
    for (let i = index - 1; i >= 0; i--) {
        const p = settled(i);
        if (p != null) return p;
    }
    for (let i = index; i < ITEMS.length; i++) {
        const p = settled(i);
        if (p != null) return p;
    }
    return null;
}

/** Keep unassigned logos first and anchor each numbered pack logo before its pack. */
function anchorPackLogos(): void {
    const unassigned: PanelItem[] = [];
    const numbered = new Map<number, PanelItem[]>();
    const nonLogos: PanelItem[] = [];
    const packsWithIncluded = new Set<number>();
    for (const it of ITEMS) {
        if (it.isLogo) {
            if (typeof it.pack === 'number' && it.pack > 0) {
                const list = numbered.get(it.pack) ?? [];
                list.push(it);
                numbered.set(it.pack, list);
            } else {
                unassigned.push(it);
            }
        } else {
            if (it.included && typeof it.pack === 'number' && it.pack > 0) {
                packsWithIncluded.add(it.pack);
            }
            nonLogos.push(it);
        }
    }
    const out: PanelItem[] = [...unassigned];
    for (const it of nonLogos) {
        if (typeof it.pack === 'number' && it.pack > 0 && numbered.has(it.pack)) {
            if (it.included || !packsWithIncluded.has(it.pack)) {
                const logos = numbered.get(it.pack);
                if (logos) out.push(...logos);
                numbered.delete(it.pack);
            }
        }
        out.push(it);
    }
    const leftover = [...numbered.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, logos] of leftover) out.push(...logos);
    ITEMS.splice(0, ITEMS.length, ...out);
}

/** Accept a grid or tray drop, re-stamping moved cards into the aimed pack. */
function acceptDrop(): boolean {
    const keys = [...(holdDragKeys ?? carried)];
    if (!canUnhold(keys, true)) return false;
    const byKey = new Map(ITEMS.map(it => [it.key, it]));
    for (const k of keys) {
        const it = byKey.get(k);
        if (!it || it.isLogo || (!it.included && !holdDragKeys?.has(k))) continue;
        if (typeof aimedPack === 'number') {
            if (it.pack !== aimedPack) it.pack = aimedPack;
        } else if (aimedPack === null && it.pack != null) delete it.pack;
    }
    if (holdDragKeys) {
        for (const k of holdDragKeys) {
            const item = ITEMS.find(x => x.key === k);
            if (item) setIncluded(item, true);
        }
        holdDragKeys = null;
    }
    anchorPackLogos();
    relayout();
    updateCount();
    markSelDirty();
    return true;
}

// On the DOCUMENT, not the grid. Grid events bubble here anyway, and at the top
// of the window the pointer is over the sticky header -- where the grid's own
// handler never fires, which is exactly when scrolling up is wanted.
document.addEventListener('dragover', (e: DragEvent) => {
    if (dragKey === null) return;
    e.preventDefault();
    if (!(e.target instanceof Element) || !e.target.closest('#grid')) {
        clearDropMark();
        clearDragTarget();
    }
    edgeScroll(e.clientY);
});
document.addEventListener('dragend', () => endDrag(false));
document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (dragKey !== null && e.key === 'Escape') {
        e.preventDefault();
        endDrag(false);
    }
});
// Allow drops inside #grid margin when aimedPack was set; cancel only outside.
document.addEventListener('drop', (e: DragEvent) => {
    if (dragKey === null) return;
    e.preventDefault();
    const inGrid = e.target instanceof Element && !!e.target.closest('#grid');
    if (!inGrid) endDrag(false);
    else if (aimedPack !== undefined) {
        stopEdgeScroll();
        if (!acceptDrop()) endDrag(false);
        else {
            commitDrag();
            endDrag(true);
        }
    }
});
