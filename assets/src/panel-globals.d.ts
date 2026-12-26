// Shared globals injected by panel.html and domain types shared across the
// eight panel scripts compiled together under assets/tsconfig.panel.json.
declare const TOKEN: string;
declare const PREVIEW_TIERS: {
    full: { size: number; fps: number };
    compact: { size: number; fps: number };
};
declare const HIDDEN: number;
declare const STALE: string;
declare const PER_SET: number;

type MediaFormat = 'static' | 'animated' | 'video';
type Backdrop = 'checker' | 'light' | 'dark' | 'gray' | 'black' | 'white' | 'custom';
type PackRef = number | `new:${number}` | null;
type FilterField = 'format' | 'status';

interface PanelItem {
    key: string;
    fmt: MediaFormat;
    included: boolean;
    isLogo?: boolean;
    label?: string;
    emoji?: string;
    copyId?: string;
    sourceSets?: string[];
    pack?: number | null;
}

interface PackStart {
    index: number;
    pack: number | null;
}

interface SepInfo {
    run: number;
    title: string;
    pack: number | null;
    from: number;
    to: number;
    used: number;
    free: number;
    over: number;
}

interface SepRow {
    sep: SepInfo;
    at: number;
    top: number;
    h: number;
}

interface CardRow {
    sep?: undefined;
    start: number;
    end: number;
    indices: number[];
    top: number;
    h: number;
}

type GridRow = SepRow | CardRow;

interface HoldOrigin {
    index: number;
    pack: PackRef;
    slot: number;
    anchor?: string;
}

interface HoldRun {
    first: string | null;
    last: string | null;
    before: string | null;
    after: string | null;
    slot: number;
    pack?: PackRef;
    previous?: string | null;
    next?: string | null;
}

interface HoldRunGroup {
    start: number;
    end: number;
    pack: PackRef;
    members: PanelItem[];
}

interface PanelSnapshot {
    order: string[];
    included: string[];
    packs: [string, number][];
    picked: string[];
    selMode: boolean;
    lastPick: string | null;
    lastHeldPick: string | null;
    lastClickKey: string | null;
    holds: [string, HoldOrigin][];
    runs: [string, HoldRun][];
    zoom: number;
    anim: boolean;
    animAll: boolean;
    animHover: boolean;
    videoReal: boolean;
    bg: Backdrop;
}

interface DraftSnapshot {
    order: string[];
    included?: string[] | null;
    packs?: [string, number | null][] | null;
    holds?: [string, HoldOrigin][] | null;
    runs?: unknown;
}

interface SelectionPayload {
    excluded: string[];
    known: string[];
    packs: [string, number][];
}

interface AlertSpec {
    why: string;
    permanent: boolean;
}

interface ApiPostResult {
    ok: boolean;
    status: number;
    json: Record<string, unknown>;
}

interface FilterState {
    query: string;
    format: string;
    status: string;
}

interface UILogEvent {
    event: string;
    [field: string]: string | number | boolean | undefined;
}
