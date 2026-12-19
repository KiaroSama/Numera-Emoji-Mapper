// Holding tray, pack assignment projection, drop acceptance, and client UI logging.
"use strict";

const holdOrigins = new Map<string, HoldOrigin>();
const holdRuns = new Map<string, HoldRun>();

const holding = requireEl("holding");
const holdCards = requireEl("holdCards");
const holdCount = requireEl("holdCount");
let holdDragKeys: Set<string> | null = null;

// Run identity is separate from the public origin records: one pack can have
// several runs, and an automatic run does not include the preceding global logo.
function holdingRunGroups(items: readonly PanelItem[]): HoldRunGroup[] {
    const starts = packStartsFor(items).starts;
    const bounds = [
        0,
        ...starts.map((run) => run.index).filter((index) => index > 0),
        items.length,
    ];
    const groups: HoldRunGroup[] = [];
    let run = -1;
    for (let i = 0; i + 1 < bounds.length; i++) {
        const start = bounds[i];
        const end = bounds[i + 1];
        if (start === end) continue;
        while (run + 1 < starts.length && starts[run + 1].index <= start) run++;
        const pack: PackRef = starts[run]?.pack ?? `new:${Math.max(0, run)}`;
        groups.push({
            start,
            end,
            pack,
            members: items.slice(start, end).filter((it) => it.included || it.isLogo),
        });
    }
    return groups;
}
function holdRunsFor(items: readonly PanelItem[]): Map<string, HoldRun> {
    const groups = holdingRunGroups(items);
    const out = new Map<string, HoldRun>();
    const after = new Array<string | null>(groups.length);
    let next: string | null = null;
    for (let i = groups.length - 1; i >= 0; i--) {
        after[i] = next;
        next = groups[i].members[0]?.key ?? next;
    }
    let before: string | null = null;
    for (let i = 0; i < groups.length; i++) {
        const group = groups[i];
        let slot = 0;
        const refs = {
            first: group.members[0]?.key ?? null,
            last: group.members.at(-1)?.key ?? null,
            before,
            after: after[i],
        };
        for (const it of items.slice(group.start, group.end)) {
            out.set(it.key, {
                ...refs,
                slot,
                pack: group.pack,
                previous: group.members[slot - 1]?.key ?? null,
                next: group.members[slot + (it.included || it.isLogo ? 1 : 0)]?.key ?? null,
            });
            if (it.included || it.isLogo) slot++;
        }
        before = group.members.at(-1)?.key ?? before;
    }
    return out;
}

function originFor(it: PanelItem, items: readonly PanelItem[] = ITEMS): HoldOrigin {
    const index = items.indexOf(it);
    const starts = packStartsFor(items).starts;
    const run = starts.filter((s) => s.index <= index).pop();
    let pack: PackRef = it.pack ?? null;
    if (pack === null) {
        pack = run ? (run.pack ?? `new:${starts.indexOf(run)}`) : "new:0";
    }
    const start = run ? run.index : 0;
    return {
        index,
        pack,
        slot: items.slice(start, index).filter((x) => x.included || x.isLogo).length,
        anchor: items[start]?.key,
    };
}
// Every item's origin as the ONE current state gives it (holdKeys: the picks
// leave together, so none of them sees the others gone). One packStarts() for
// the batch instead of two per item.
function originsFor(items: readonly PanelItem[]): Map<string, HoldOrigin> {
    const want = new Set(items);
    const starts = packStarts().starts;
    const out = new Map<string, HoldOrigin>();
    let run = -1;
    let slot = 0;
    let before = 0;
    for (let i = 0; i < ITEMS.length; i++) {
        const it = ITEMS[i];
        if (run + 1 < starts.length && starts[run + 1].index === i) {
            run++;
            slot = 0;
        }
        if (want.has(it)) {
            const r = run >= 0 ? starts[run] : null;
            const pack: PackRef = it.pack ?? (r ? (r.pack ?? `new:${run}`) : "new:0");
            out.set(it.key, {
                index: i,
                pack,
                slot: r ? slot : before,
                anchor: ITEMS[r ? r.index : 0]?.key,
            });
        }
        if (it.included || it.isLogo) {
            slot++;
            before++;
        }
    }
    return out;
}

interface BatchRunState {
    n: number;
    last: PackStart | null;
    cur?: number;
    inPack?: number;
    slot: number;
}

// setIncluded() for a whole batch, in ITEMS order, with exactly its sequential
// meaning: each origin is taken with every EARLIER item of the batch already
// toggled and every later one not yet. It walks ITEMS once, carrying both of
// packStarts()'s ways of drawing runs, instead of two packStarts() and a slice
// per item -- the difference between ~60 ms and a few for "Deselect all" on
// a thousand cards. panel_perf.spec.ts BulkHoldEquivalence holds it to
// the item-by-item result.
function setIncludedMany(pairs: readonly [PanelItem, boolean][]): void {
    const on = new Map<PanelItem, boolean>();
    for (const [it, v] of pairs) if (!it.isLogo && it.included !== v) on.set(it, v);
    if (!on.size) return;
    const runs = holdRunsFor(ITEMS);
    const logo = ITEMS.find((x) => x.isLogo);
    const capacity = PER_SET - (logo ? 1 : 0);
    let members = ITEMS.filter((x) => x.pack != null && x.included).length;
    const M: BatchRunState = { n: 0, last: null, cur: undefined, slot: 0 };
    const C: BatchRunState = { n: 0, last: null, inPack: 0, slot: 0 };
    let before = 0;
    const stepM = (s: BatchRunState, it: PanelItem, inc: boolean, i: number): void => {
        if (inc && it.pack != null && (!s.n || it.pack !== s.cur)) {
            s.n++;
            s.cur = it.pack;
            s.last = { index: i, pack: it.pack };
            s.slot = 0;
        }
    };
    const stepC = (s: BatchRunState, it: PanelItem, inc: boolean, i: number): void => {
        if (!it.isLogo && inc) {
            if ((s.inPack ?? 0) === 0) {
                s.n++;
                s.last = { index: i, pack: null };
                s.slot = 0;
            }
            s.inPack = (s.inPack ?? 0) + 1;
            if (s.inPack >= capacity) s.inPack = 0;
        }
    };
    for (let i = 0; i < ITEMS.length; i++) {
        const it = ITEMS[i];
        const hasOverride = on.has(it);
        const next = hasOverride ? (on.get(it) ?? it.included) : it.included;
        if (hasOverride && !next) {
            // Its origin, with the item itself still included, as originFor() sees it.
            const m: BatchRunState = { ...M };
            const c: BatchRunState = { ...C };
            stepM(m, it, true, i);
            stepC(c, it, true, i);
            const s = members > 0 ? m : c;
            const r = s.last;
            const pack: PackRef = it.pack ?? (r ? (r.pack ?? `new:${s.n - 1}`) : "new:0");
            holdOrigins.set(it.key, {
                index: i,
                pack,
                slot: r ? (r.index === i ? 0 : s.slot) : before,
                anchor: ITEMS[r ? r.index : 0]?.key,
            });
            const runInfo = runs.get(it.key);
            if (runInfo) holdRuns.set(it.key, runInfo);
        } else if (hasOverride) {
            holdOrigins.delete(it.key);
            holdRuns.delete(it.key);
        }
        if (hasOverride) {
            if (it.pack != null) members += next ? 1 : -1;
            it.included = next;
            setCard(it);
        }
        stepM(M, it, it.included, i);
        stepC(C, it, it.included, i);
        if (it.included || it.isLogo) {
            M.slot++;
            C.slot++;
            before++;
        }
    }
}

function setIncluded(
    it: PanelItem,
    on: boolean,
    origin: HoldOrigin | null = null,
    run: HoldRun | null = null,
): void {
    if (it.isLogo || it.included === on) return;
    if (!on) {
        holdOrigins.set(it.key, origin ?? originFor(it));
        const resolvedRun = run ?? holdRunsFor(ITEMS).get(it.key);
        if (resolvedRun) holdRuns.set(it.key, resolvedRun);
    } else {
        holdOrigins.delete(it.key);
        holdRuns.delete(it.key);
    }
    it.included = on;
    setCard(it);
}

// The tray is windowed like the grid: a thousand held emoji used to be a
// thousand cards and a thousand images in the header. Only the held cards near
// the tray's visible stretch are mounted; two spacers stand in for the rest.
// Card pitch is arithmetic -- 64 px wide plus the 6 px gap (.hcard / .hcards).
const TRAY_PITCH = 70;
const TRAY_GAP = 6;
const TRAY_BUFFER = 10;
const trayCards = new Map<string, HTMLDivElement>(); // key -> mounted tray card
const trayLead = el("div", "hspacer");
const trayTail = el("div", "hspacer");
function traySpacer(node: HTMLElement, count: number): void {
    if (count > 0) {
        node.style.width = count * TRAY_PITCH - TRAY_GAP + "px";
        node.style.display = "";
    } else node.style.display = "none";
}
function trayWindow(n: number): [number, number] {
    const off =
        holdCards.getBoundingClientRect().left -
        holding.getBoundingClientRect().left +
        holding.scrollLeft;
    const lo = Math.max(0, Math.floor((holding.scrollLeft - off) / TRAY_PITCH) - TRAY_BUFFER);
    const hi = Math.min(
        n - 1,
        Math.ceil((holding.scrollLeft - off + holding.clientWidth) / TRAY_PITCH) + TRAY_BUFFER,
    );
    return [lo, hi];
}
function renderHolding(): void {
    const held = ITEMS.filter((x) => !x.isLogo && !x.included);
    holdCount.textContent = String(held.length);
    requireEl<HTMLButtonElement>("unholdAll").disabled = !held.length;
    // Never re-window under a drag: the source card must stay in the document,
    // and the drop re-renders the tray anyway.
    if (dragKey !== null) return;
    const [lo, hi] = held.length ? trayWindow(held.length) : [0, -1];
    const existing = trayCards;
    const desired: HTMLDivElement[] = [];
    for (const it of held.slice(lo, hi + 1)) {
        let c = existing.get(it.key);
        if (!c) {
            c = el("div", "hcard");
            c.draggable = true;
            c.dataset.key = it.key;
            c.title = it.label || it.key;
            const img = el("img");
            img.alt = it.label || "";
            img.loading = "lazy";
            img.decoding = "async";
            img.src = "/preview/" + encodeURIComponent(it.key) + "?still=1&size=72";
            const pick = el("span", "pick");
            const button = el("button", "", "Unhold");
            button.type = "button";
            button.draggable = false;
            button.setAttribute("aria-label", "Unhold " + (it.label || it.key));
            // Picked held emoji come back together; an unpicked one is still the
            // single-card gesture that has always been here.
            button.onclick = (e) => {
                e.stopPropagation();
                const many = heldPicked();
                unholdKeys(many.includes(it.key) && many.length > 1 ? many : [it.key]);
            };
            c.append(img, pick, button);
        }
        c.classList.toggle("picked", picked.has(it.key));
        desired.push(c);
    }
    const keep = new Set(desired);
    for (const [k, c] of [...existing])
        if (!keep.has(c)) {
            c.remove();
            existing.delete(k);
        }
    for (const c of desired) {
        const key = c.dataset.key;
        if (key) existing.set(key, c);
    }
    traySpacer(trayLead, lo);
    traySpacer(trayTail, held.length ? held.length - 1 - hi : 0);
    // Reuse thumbnails. Rebuilding every image on a pick or undo discarded their decoders.
    const order: HTMLElement[] = [trayLead, ...desired, trayTail];
    let cursor: ChildNode | null = holdCards.firstChild;
    for (const c of order) {
        if (c === cursor) cursor = cursor.nextSibling;
        else holdCards.insertBefore(c, cursor);
    }
    while (cursor) {
        const n = cursor;
        cursor = cursor.nextSibling;
        n.remove();
    }
    if (!held.length) holdCards.appendChild(el("span", "hempty", "Empty"));
    // No measure() here: the header's ResizeObserver (panel-grid.ts) re-measures
    // when the tray actually changes height, not on every count update.
}
onCountUpdated = renderHolding;
let trayRaf: number | null = null;
holding.addEventListener(
    "scroll",
    () => {
        if (trayRaf === null)
            trayRaf = requestAnimationFrame(() => {
                trayRaf = null;
                renderHolding();
            });
    },
    { passive: true },
);

// --- The tray joins selection mode ---------------------------------------
// Held emoji were pickable nowhere: the pick box lives on a grid card, and a
// held one has no grid card, so they could only be moved one Unhold at a time.
function heldOrder(): string[] {
    return ITEMS.filter((x) => !x.isLogo && !x.included).map((x) => x.key);
}
function heldPicked(): string[] {
    return heldOrder().filter((k) => picked.has(k));
}
// markPicked paints cards.get(key) -- the GRID node, which a held emoji lacks.
onPickChanged = (key: string, on: boolean): void => {
    trayCards.get(key)?.classList.toggle("picked", on); // unmounted: set on mount
};
// CLICK, on the whole card -- and click is what makes this safe rather than a
// gesture conflict. A drag emits dragstart/drop/dragend and NO click, measured,
// so the two gestures separate themselves by what the user DID. The previous
// version separated them by where the user PRESSED: a pointerdown on the pick
// box only. That box is 1.3em on a 64px card, about 17px, so selecting a run
// meant hitting a small target twice and a click on the card did nothing --
// which is why multi-select, and the multi-card drag that depends on it, both
// looked broken while the logic underneath was correct.
//
// One handler, not two. Keeping the box's own pointerdown as well would make a
// click on the box toggle twice and net to zero. The box is a child of the
// card, so this covers it; the tray has no drag-paint, and `dragstart` already
// refuses a drag that begins on the box.
let lastHeldPick: string | null = null;
holdCards.addEventListener("click", (e: MouseEvent) => {
    if (!selMode || !(e.target instanceof Element)) return;
    // Unhold owns its own click and must never move the selection.
    if (e.target.closest("button")) return;
    const card = e.target.closest<HTMLElement>(".hcard");
    const key = card?.dataset.key;
    if (!key) return;
    const order = heldOrder();
    const i = order.indexOf(key);
    if (i < 0) return;
    remember();
    const anchor = lastHeldPick !== null ? order.indexOf(lastHeldPick) : -1;
    const on = !picked.has(order[i]);
    const [a, b] = e.shiftKey && anchor >= 0 ? [Math.min(anchor, i), Math.max(anchor, i)] : [i, i];
    for (let k = a; k <= b; k++) markPicked(order[k], on);
    if (!e.shiftKey || anchor < 0) lastHeldPick = order[i];
    paintSelLabel();
});

// Project the complete gesture without changing live items or their origins.
// Inserting a stamp can switch automatic runs to membership, including cards
// that were not held; validation and commit must use this same final placement.
function projectUnhold(
    items: readonly PanelItem[],
    keys: readonly string[],
    origins: ReadonlyMap<string, HoldOrigin>,
    runs: ReadonlyMap<string, HoldRun> = new Map(),
): PanelItem[] {
    const projected = items.map((it) => ({ ...it }));
    const byKey = new Map(projected.map((it) => [it.key, it]));
    const originalByKey = new Map(items.map((it) => [it.key, it]));
    const restoring = new Set(keys);
    const fallback = holdRunsFor(
        items.map((it) => (restoring.has(it.key) ? { ...it, included: true } : it)),
    );
    const restoringItems: { it: PanelItem; origin: HoldOrigin; run: HoldRun | undefined }[] = [];
    for (const key of keys) {
        const orig = originalByKey.get(key);
        const clone = byKey.get(key);
        if (!orig || !clone || orig.isLogo || orig.included) continue;
        restoringItems.push({
            it: clone,
            origin: origins.get(key) ?? originFor(orig, items),
            run: runs.get(key),
        });
    }
    restoringItems.sort((a, b) => a.origin.index - b.origin.index);
    for (const { it, origin, run } of restoringItems) {
        const inferred = fallback.get(it.key);
        // Legacy drafts have no saved neighbour proof. Keep their original slot
        // semantics instead of mistaking the current layout for captured history.
        const refs: HoldRun = run ?? {
            first: inferred?.first ?? null,
            last: inferred?.last ?? null,
            before: inferred?.before ?? null,
            after: inferred?.after ?? null,
            slot: origin.slot,
        };
        const pack = refs.pack === undefined ? origin.pack : refs.pack;
        const marker = projected.indexOf(it);
        projected.splice(marker, 1);
        const indexOf = (key: string | null | undefined): number =>
            !key || key === it.key ? -1 : projected.findIndex((x) => x.key === key);
        const sameRun = (saved: HoldRun | undefined): saved is HoldRun =>
            Boolean(saved) &&
            saved?.pack === pack &&
            saved.first === refs.first &&
            saved.last === refs.last &&
            saved.before === refs.before &&
            saved.after === refs.after;
        // Neighbours and placement pack were captured together, unlike the public
        // sequential bulk origins. A held marker can itself have moved: follow its
        // original links within this run until a live neighbour proves the place.
        const anchor = (side: "previous" | "next"): number => {
            const seen = new Set([it.key]);
            const reverse: "previous" | "next" = side === "previous" ? "next" : "previous";
            let from = it.key;
            let key = refs[side];
            while (typeof key === "string" && !seen.has(key)) {
                seen.add(key);
                const item = byKey.get(key);
                if (!item) return -1;
                if (item.included || item.isLogo)
                    return item.pack == null || item.pack === pack ? projected.indexOf(item) : -1;
                const saved = runs.get(key);
                if (!sameRun(saved) || saved[reverse] !== from) return -1;
                from = key;
                key = saved[side];
            }
            return -1;
        };
        const previous = anchor("previous");
        const next = anchor("next");
        if ((previous >= 0 || next >= 0) && (previous < 0 || next < 0 || previous < next)) {
            projected.splice(next >= 0 ? next : previous + 1, 0, it);
            it.included = true;
            continue;
        }
        // An edit can reverse the original neighbours (for example moving the
        // preceding card to the end). Keep the established current-slot fallback.
        const groups = holdingRunGroups(projected);
        const before = indexOf(refs.before);
        const after = indexOf(refs.after);
        let group: HoldRunGroup | null = null;
        for (const key of [refs.first, refs.last]) {
            const index = indexOf(key);
            if (index < 0 || !projected[index].included) continue;
            const candidate = groups.find((g) => g.start <= index && index < g.end);
            if (candidate?.pack === pack) {
                group = candidate;
                break;
            }
        }
        // The saved extent remains meaningful when all its stamps are held and
        // current runs merge or split. A surviving member is the fallback when a
        // boundary disappeared; a moved held marker is never the primary anchor.
        let lo =
            refs.before === null
                ? 0
                : before >= 0
                  ? before + 1
                  : group
                    ? group.start
                    : Math.min(marker, projected.length);
        let hi =
            refs.after === null ? projected.length : after >= 0 ? after : group ? group.end : lo;
        const extent =
            (refs.before === null || before >= 0) &&
            (refs.after === null || after >= 0) &&
            lo <= hi;
        if (previous < 0 && next < 0 && extent) {
            // With no live member, an unmoved held peer can still prove the gap.
            // Require reciprocal original links and intact exterior fences; a held
            // marker dragged outside its saved run is not placement evidence.
            const peer = (side: "previous" | "next"): number => {
                const key = refs[side];
                if (!key) return -1;
                const index = indexOf(key);
                const saved = runs.get(key);
                const reverse: "previous" | "next" = side === "previous" ? "next" : "previous";
                return index >= lo &&
                    index < hi &&
                    !projected[index].included &&
                    sameRun(saved) &&
                    saved[reverse] === it.key
                    ? index
                    : -1;
            };
            const left = peer("previous");
            const right = peer("next");
            if ((left >= 0 || right >= 0) && (left < 0 || right < 0 || left < right)) {
                projected.splice(right >= 0 ? right : left + 1, 0, it);
                it.included = true;
                continue;
            }
        }
        if (lo > hi) {
            lo = group ? group.start : Math.min(marker, projected.length);
            hi = group ? group.end : lo;
        }
        const members = projected
            .slice(lo, hi)
            .filter((x) => (x.included || x.isLogo) && (x.pack == null || x.pack === pack));
        const following = members[refs.slot];
        const last = members.at(-1);
        const at = following
            ? projected.indexOf(following)
            : last
              ? projected.indexOf(last) + 1
              : lo;
        projected.splice(at, 0, it);
        it.included = true;
    }
    return projected;
}

function canUnhold(
    keys: readonly string[],
    atDrop = false,
    projected: PanelItem[] | null = null,
): boolean {
    const moving = new Set(keys);
    // Count the state acceptDrop will commit. Old stamps in the drag preview can
    // temporarily assign an unstamped neighbour to the wrong run. A grid drag
    // can also carry held picks without activating them; only a tray drop does.
    const items =
        projected ??
        (atDrop
            ? ITEMS.map((it) =>
                  moving.has(it.key) && !it.isLogo && (it.included || holdDragKeys?.has(it.key))
                      ? {
                            ...it,
                            pack: aimedPack === undefined ? it.pack : aimedPack,
                            included: it.included || Boolean(holdDragKeys?.has(it.key)),
                        }
                      : it,
              )
            : projectUnhold(ITEMS, keys, holdOrigins, holdRuns));
    const counts = countsByPack(items);
    const logos = items.filter((x) => x.isLogo);
    const fits = (pack: PackRef, count: number): boolean => {
        // The global brand logo ships in every pack; a live logo reserves its own.
        const logoSlot = logos.some((x) => x.pack == null || x.pack === pack) ? 1 : 0;
        if (count + logoSlot > PER_SET) {
            const label = typeof pack === "number" ? "Pack " + pack : "That pack";
            toast(
                atDrop
                    ? `${label} is full (${PER_SET}/${PER_SET}). Hold one of its emoji first, then bring this one in.`
                    : `${label} is full (${PER_SET}/${PER_SET}). Its original place is occupied; hold or move another emoji before Unhold.`,
            );
            return false;
        }
        return true;
    };
    let beforeCounts = countsByPack(ITEMS);
    if (atDrop) {
        beforeCounts = new Map<PackRef, number>();
        if (dragSnap) {
            const byKey = new Map(ITEMS.map((it) => [it.key, it]));
            const packs = new Map(dragSnap.packs);
            const included = new Set(dragSnap.included);
            const before: PanelItem[] = [];
            for (const key of dragSnap.order) {
                const it = byKey.get(key);
                if (it)
                    before.push({ ...it, pack: packs.get(it.key), included: included.has(it.key) });
            }
            beforeCounts = countsByPack(before);
        }
    }
    // Restoring or moving a boundary can change a neighbour's inferred pack on
    // either side. Existing overflow may stay unchanged or shrink, never grow.
    for (const [pack, count] of counts) {
        if (count > (beforeCounts.get(pack) ?? 0) && !fits(pack, count)) return false;
    }
    return true;
}
function unholdKeys(keys: readonly string[]): boolean {
    const active = keys.filter((k) => ITEMS.some((x) => x.key === k && !x.isLogo && !x.included));
    if (!active.length) return false;
    const projected = projectUnhold(ITEMS, active, holdOrigins, holdRuns);
    if (!canUnhold(active, false, projected)) return false;
    remember();
    // Preserve the original item objects captured by mounted card handlers.
    applyOrder(projected.map((it) => it.key));
    for (const key of active) {
        const item = ITEMS.find((it) => it.key === key);
        if (item) setIncluded(item, true);
    }
    relayout();
    updateCount();
    markSelDirty();
    saveOrder();
    return true;
}
requireEl("unholdAll").onclick = () =>
    unholdKeys(ITEMS.filter((x) => !x.included && !x.isLogo).map((x) => x.key));

function holdKeys(keys: ReadonlySet<string>, snap?: PanelSnapshot): void {
    const items = ITEMS.filter((x) => keys.has(x.key) && !x.isLogo && x.included);
    if (!items.length) return;
    remember(snap);
    const origins = originsFor(items);
    const runs = holdRunsFor(ITEMS);
    for (const it of items)
        setIncluded(it, false, origins.get(it.key) ?? null, runs.get(it.key) ?? null);
    clearPicked();
    relayout();
    updateCount();
    markSelDirty();
}
requireEl("toHold").onclick = () => {
    if (!picked.size) {
        toast("Pick something first");
        return;
    }
    holdKeys(picked);
};
holding.addEventListener("dragover", (e: DragEvent) => {
    if (dragKey === null || holdDragKeys) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    holding.classList.add("drop");
});
holding.addEventListener("dragleave", (e: DragEvent) => {
    if (!(e.relatedTarget instanceof Node) || !holding.contains(e.relatedTarget))
        holding.classList.remove("drop");
});
holding.addEventListener("drop", (e: DragEvent) => {
    holding.classList.remove("drop");
    if (dragKey === null || holdDragKeys || !dragSnap) return;
    e.preventDefault();
    e.stopPropagation();
    const snap = dragSnap;
    const keys = new Set(carried);
    applyOrder(snap.order);
    endDrag(true);
    holdKeys(keys, snap);
});
holdCards.addEventListener("dragstart", (e: DragEvent) => {
    const card = e.target instanceof Element ? e.target.closest<HTMLElement>(".hcard") : null;
    const key = card?.dataset.key;
    if (
        !card ||
        !key ||
        filtersActive() ||
        (e.target instanceof Element && (e.target.closest("button") || e.target.closest(".pick")))
    ) {
        e.preventDefault();
        return;
    }
    dragKey = key;
    dragSnap = snapshot();
    aimedPack = undefined;
    // Dragging a PICKED held card carries every picked held emoji, the same way
    // the grid carries a picked run; an unpicked one stays the single gesture.
    const many = heldPicked();
    holdDragKeys = new Set(many.includes(dragKey) && many.length > 1 ? many : [dragKey]);
    carried.clear();
    for (const k of holdDragKeys) carried.add(k);
    if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try {
            e.dataTransfer.setData("text/plain", dragKey);
        } catch {}
    }
});
holdCards.addEventListener("dragend", () => {
    holdDragKeys = null;
});

const initialHoldRuns = holdRunsFor(ITEMS.map((it) => ({ ...it, included: true })));
for (const it of ITEMS) {
    if (!it.included && !it.isLogo) {
        holdOrigins.set(it.key, originFor(it));
        const runInfo = initialHoldRuns.get(it.key);
        if (runInfo) holdRuns.set(it.key, runInfo);
    }
}

// Logging is separate from the save queues: a log failure cannot block curation.
const uiEvents: UILogEvent[] = [];
let uiLogTimer: ReturnType<typeof setTimeout> | null = null;
let uiLogFlight = false;
function logUI(
    event: string,
    fields: Record<string, string | number | boolean | undefined> = {},
): void {
    if (uiEvents.length >= 32) uiEvents.shift();
    uiEvents.push({ event, ...fields });
    if (uiLogTimer === null)
        uiLogTimer = setTimeout(() => {
            void flushUILog();
        }, 1000);
}
async function flushUILog(): Promise<void> {
    uiLogTimer = null;
    if (uiLogFlight || !uiEvents.length) return;
    uiLogFlight = true;
    const ac = new AbortController();
    const deadline = setTimeout(() => ac.abort(), 3000);
    const batch = uiEvents.splice(0, 32);
    const send = (): Promise<Response> =>
        fetch("/api/client-log", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Panel-Token": TOK },
            body: JSON.stringify({ events: batch }),
            signal: ac.signal,
            keepalive: true,
        });
    try {
        const res = await send();
        if (res.status === 403 && (await refreshToken(ac.signal))) await send();
    } catch {
        /* best effort, without an infinite retry queue */
    } finally {
        clearTimeout(deadline);
        uiLogFlight = false;
        if (uiEvents.length && uiLogTimer === null)
            uiLogTimer = setTimeout(() => {
                void flushUILog();
            }, 1000);
    }
}
const loggedButtons: Readonly<Record<string, string>> = {
    toHold: "hold",
    unholdAll: "unhold",
    undo: "undo",
    redo: "redo",
    resetAll: "reset",
    selmode: "selection",
    all: "selection",
    none: "selection",
    inv: "selection",
    anim: "animation",
    animAll: "animation",
    animHover: "animation",
    videoReal: "animation",
    bg: "backdrop",
    zoomIn: "zoom",
    zoomOut: "zoom",
    zoomReset: "zoom",
};
document.addEventListener("click", (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    const button = e.target.closest("button");
    const name =
        button && (loggedButtons[button.id] ?? (button.closest(".hcard") ? "unhold" : null));
    if (name) logUI(name, { count: picked.size, zoom });
});
function errorNameOf(value: unknown): string {
    if (typeof value === "object" && value !== null && "name" in value) {
        const raw = value.name;
        if (typeof raw === "string" && /^[A-Za-z]{0,30}Error$/.test(raw)) return raw;
    }
    return "Error";
}
addEventListener("error", (e: ErrorEvent) => {
    const source = (
        String(e.filename || "")
            .split("/")
            .pop() ?? ""
    ).split("?")[0];
    const known = [
        "panel-grid.js",
        "panel-motion.js",
        "panel-save.js",
        "panel-drag.js",
        "panel-actions.js",
        "panel-holding.js",
        "panel-draft.js",
        "panel-filter.js",
    ];
    logUI("error", {
        name: errorNameOf(e.error),
        source: known.includes(source) ? source : "window",
        line: e.lineno || 0,
        column: e.colno || 0,
    });
});
addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
    logUI("error", { name: errorNameOf(e.reason), source: "promise" });
});
logUI("ready", { count: ITEMS.length, zoom });
