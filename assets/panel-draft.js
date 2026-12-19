"use strict";
// panel-draft.ts -- curation history, Save checkpoints, and draft import/export.
const HISTORY_MAX = 100;
let past = [];
let future = [];
let restoring = false;
let pastTopSig = null;
let savedSnapshot = null;
let pendingSaveSnapshot = null;
function snapshot() {
    const packs = [];
    for (const x of ITEMS) {
        if (typeof x.pack === "number")
            packs.push([x.key, x.pack]);
    }
    return {
        order: ITEMS.map((x) => x.key),
        included: ITEMS.filter((x) => x.included).map((x) => x.key),
        packs,
        picked: [...picked],
        selMode,
        lastPick,
        lastHeldPick,
        lastClickKey,
        holds: [...holdOrigins],
        runs: [...holdRuns],
        zoom,
        anim: ANIM_ON,
        animAll: ANIM_ALL,
        animHover: ANIM_HOVER,
        videoReal: VIDEO_REAL,
        bg: BGS.find((x) => document.body.classList.contains("bg-" + x)) ?? "checker",
    };
}
function remember(snap) {
    if (restoring)
        return;
    const state = snap ?? snapshot();
    const sig = JSON.stringify(state);
    if (!past.length || pastTopSig !== sig) {
        past.push(state);
        pastTopSig = sig;
    }
    if (past.length > HISTORY_MAX)
        past.shift();
    future.length = 0;
    updateHistoryButtons();
}
function applyOrder(order) {
    const pos = new Map(order.map((k, i) => [k, i]));
    ITEMS.sort((a, b) => (pos.get(a.key) ?? 0) - (pos.get(b.key) ?? 0));
}
function applySnapshot(snap, persist = true) {
    const before = ITEMS.filter((x) => !x.isLogo)
        .map((x) => x.key)
        .join("\0");
    restoring = true;
    try {
        applyOrder(snap.order);
        const inc = new Set(snap.included);
        for (const it of ITEMS)
            if (!it.isLogo) {
                it.included = inc.has(it.key);
                setCard(it);
            }
        // Before relayout: the stamp decides the runs, so restoring order without
        // it would undo the move on screen and keep the new pack number underneath.
        if (snap.packs) {
            const want = new Map(snap.packs);
            for (const it of ITEMS) {
                if (want.has(it.key))
                    it.pack = want.get(it.key);
                else
                    delete it.pack; // Absence is part of the snapshot, too.
            }
        }
        holdOrigins.clear();
        for (const [k, v] of snap.holds ?? [])
            holdOrigins.set(k, v);
        holdRuns.clear();
        const held = new Set(ITEMS.filter((it) => !it.isLogo && !it.included).map((it) => it.key));
        for (const [key, run] of readHoldRuns(snap.runs))
            if (held.has(key))
                holdRuns.set(key, run);
        clearPicked();
        for (const k of snap.picked ?? [])
            markPicked(k, true);
        selMode = Boolean(snap.selMode);
        lastPick = snap.lastPick;
        lastHeldPick = snap.lastHeldPick ?? null;
        lastClickKey = snap.lastClickKey;
        document.body.classList.toggle("selmode", selMode);
        requireEl("selmode").setAttribute("aria-pressed", String(selMode));
        paintSelLabel();
        ANIM_ON = snap.anim;
        prefs.set("animOn", ANIM_ON ? "1" : "0");
        if ("animAll" in snap)
            setAnimAll(snap.animAll);
        if ("animHover" in snap && ANIM_HOVER !== snap.animHover)
            setAnimHover(snap.animHover);
        if ("videoReal" in snap)
            setVideoReal(snap.videoReal);
        // Zoom must read rows for the restored inclusion/order, not a now-held anchor.
        anchorPackLogos();
        relayout();
        setZoom(snap.zoom);
        applyBg(snap.bg);
        updateCount();
        applyAnim();
        markSelDirty();
        if (persist &&
            before !==
                ITEMS.filter((x) => !x.isLogo)
                    .map((x) => x.key)
                    .join("\0"))
            saveOrder();
        updateHistoryButtons();
    }
    finally {
        restoring = false;
    }
}
function undo() {
    const prev = past.pop();
    if (!prev)
        return;
    future.push(snapshot());
    applySnapshot(prev);
    pastTopSig = past.length ? JSON.stringify(past[past.length - 1]) : null;
    toast("Undone");
}
function redo() {
    const next = future.pop();
    if (!next)
        return;
    past.push(snapshot());
    pastTopSig = JSON.stringify(past[past.length - 1]);
    applySnapshot(next);
    toast("Redone");
}
function updateHistoryButtons() {
    requireEl("undo").disabled = !past.length;
    requireEl("redo").disabled = !future.length;
}
requireEl("undo").onclick = undo;
requireEl("redo").onclick = redo;
addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) ||
        (e.target instanceof Element && e.target.closest('input,textarea,[contenteditable="true"]')))
        return;
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
    }
    else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        redo();
    }
});
requireEl("resetAll").onclick = () => {
    if (!savedSnapshot)
        return;
    remember();
    applySnapshot(savedSnapshot);
    // A previously queued Save must not arrive later and overwrite the reset.
    if (pendingSel !== null || selFlight)
        queueSelection(snapshot());
    toast("Restored the last Save");
};
function isNullableString(value) {
    return value === null || typeof value === "string";
}
function isPackRef(value) {
    return (value === null ||
        (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) ||
        (typeof value === "string" &&
            /^new:(0|[1-9][0-9]*)$/.test(value) &&
            Number.isSafeInteger(Number(value.slice(4)))));
}
function readHoldRuns(raw) {
    const out = new Map();
    if (!Array.isArray(raw))
        return out;
    for (const entry of raw) {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string")
            continue;
        const run = entry[1];
        if (!isJsonRecord(run) ||
            typeof run.slot !== "number" ||
            !Number.isSafeInteger(run.slot) ||
            run.slot < 0)
            continue;
        if (!isNullableString(run.first) ||
            !isNullableString(run.last) ||
            !isNullableString(run.before) ||
            !isNullableString(run.after))
            continue;
        const base = {
            first: run.first,
            last: run.last,
            before: run.before,
            after: run.after,
            slot: run.slot,
        };
        if (isPackRef(run.pack) && isNullableString(run.previous) && isNullableString(run.next)) {
            base.pack = run.pack;
            base.previous = run.previous;
            base.next = run.next;
        }
        out.set(entry[0], base);
    }
    return out;
}
// A refused Save tells the owner to "export the draft and reload". Exporting
// alone kept a file nothing could read back, and an afternoon of reordering was
// lost that way once.
function exportDraft() {
    const blob = new Blob([JSON.stringify({ version: 1, snapshot: snapshot() }, null, 2)], {
        type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = el("a");
    a.href = url;
    a.download = "numera-emoji-mapper-draft.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}
// Validate fields consumed by mergeDraft before remembering or applying state.
// Older drafts may omit optional lists or use null for their empty value.
function validDraftSnapshot(snap) {
    const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    const index = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    const pack = (value) => value === null || (index(value) && value > 0);
    const originPack = (value) => pack(value) ||
        (typeof value === "string" &&
            /^new:(0|[1-9][0-9]*)$/.test(value) &&
            index(Number(value.slice(4))));
    const keys = (value) => Array.isArray(value) && value.every((key) => typeof key === "string");
    const entries = (value, valid) => value == null ||
        (Array.isArray(value) &&
            value.every((entry) => Array.isArray(entry) &&
                entry.length === 2 &&
                typeof entry[0] === "string" &&
                valid(entry[1])));
    const origin = (value) => record(value) &&
        index(value.index) &&
        index(value.slot) &&
        originPack(value.pack) &&
        (value.anchor == null || typeof value.anchor === "string");
    return (record(snap) &&
        keys(snap.order) &&
        (snap.included == null || keys(snap.included)) &&
        entries(snap.packs, pack) &&
        entries(snap.holds, origin));
}
/** The page's own state with the draft's decisions laid over the keys both
 *  know. The catalog may have moved on since the export: keys the page no
 *  longer holds are dropped, keys the draft never saw keep their current
 *  state at the end. View settings (zoom, backdrop, switches) stay as they are. */
function mergeDraft(snap) {
    const page = snapshot();
    const inPage = new Set(page.order);
    const kept = new Set(snap.order.filter((k) => inPage.has(k)));
    // Only the unassigned brand logo is fixed first. A numbered live logo keeps
    // its place beside that pack's cards in the imported snapshot.
    const logos = page.order.filter((k) => {
        const item = ITEMS.find((x) => x.key === k);
        return item?.isLogo && item.pack == null;
    });
    const order = [
        ...logos,
        ...snap.order.filter((k) => kept.has(k) && !logos.includes(k)),
        ...page.order.filter((k) => !kept.has(k) && !logos.includes(k)),
    ];
    const from = (k, draftVal, pageVal) => (kept.has(k) ? draftVal : pageVal);
    const dInc = new Set(snap.included ?? []);
    const pInc = new Set(page.included);
    const included = order.filter((k) => from(k, dInc, pInc).has(k));
    const dPacks = new Map(snap.packs ?? []);
    const pPacks = new Map(page.packs);
    const packs = [];
    for (const k of order) {
        const map = from(k, dPacks, pPacks);
        if (!map.has(k))
            continue;
        const pk = map.get(k);
        if (typeof pk === "number")
            packs.push([k, pk]);
    }
    const inc = new Set(included);
    const dHolds = new Map(snap.holds ?? []);
    const pHolds = new Map(page.holds);
    const holds = [];
    for (const k of order) {
        if (inc.has(k))
            continue;
        const map = from(k, dHolds, pHolds);
        const value = map.get(k);
        if (value !== undefined)
            holds.push([k, value]);
    }
    const dRuns = readHoldRuns(snap.runs);
    const pRuns = readHoldRuns(page.runs);
    const runs = [];
    for (const k of order) {
        if (inc.has(k))
            continue;
        const map = from(k, dRuns, pRuns);
        const value = map.get(k);
        if (value !== undefined)
            runs.push([k, value]);
    }
    return {
        merged: {
            ...page,
            order,
            included,
            packs,
            holds,
            runs,
            picked: page.picked.filter((k) => inc.has(k)),
        },
        kept: kept.size,
        dropped: snap.order.filter((k) => !inPage.has(k)).length,
        added: page.order.filter((k) => !kept.has(k) && !logos.includes(k)).length,
    };
}
function importDraft(text) {
    let doc;
    try {
        doc = JSON.parse(text);
    }
    catch {
        toast("Not a draft file");
        return false;
    }
    const record = doc !== null && typeof doc === "object" && !Array.isArray(doc)
        ? doc
        : null;
    const snap = record?.snapshot;
    if (!record || record.version !== 1 || !validDraftSnapshot(snap)) {
        toast("Not a draft this panel can read");
        return false;
    }
    const { merged, kept, dropped, added } = mergeDraft(snap);
    // Never posted by itself: the owner reviews the result and presses Save.
    remember();
    applySnapshot(merged, false);
    toast(`Imported: ${kept} kept, ${dropped} not in this catalog, ${added} new since the draft. Review, then Save.`);
    return true;
}
const draftFile = requireEl("draftFile");
requireEl("importDraft").onclick = () => draftFile.click();
draftFile.addEventListener("change", () => {
    const file = draftFile.files?.[0];
    if (!file)
        return;
    const reader = new FileReader();
    reader.onload = () => {
        try {
            importDraft(String(reader.result));
        }
        finally {
            draftFile.value = "";
        }
    };
    reader.onerror = reader.onabort = () => {
        draftFile.value = "";
        toast("Could not read the draft file.");
    };
    reader.readAsText(file);
});
