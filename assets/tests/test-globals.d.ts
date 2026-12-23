// Ambient module and browser-page globals for strict Playwright/Node TypeScript tests.
declare module 'pngjs' {
    export class PNG {
        readonly width: number;
        readonly height: number;
        readonly data: Buffer;
        constructor(options: { width: number; height: number });
        static readonly sync: {
            read(buffer: Buffer): PNG;
            write(png: PNG): Buffer;
        };
    }
}

interface StubNetCall {
    path: string;
    body: Record<string, unknown>;
    settled: boolean;
    p?: Promise<Response>;
    res?: (value: Response) => void;
    rej?: (reason: unknown) => void;
}

interface SentCallSummary {
    i: number;
    path: string;
    body: Record<string, unknown>;
    settled: boolean;
}

interface StubNetState {
    calls: StubNetCall[];
    pingOk: boolean;
    passthrough: boolean;
}

interface PerfProbeState {
    swaps: number;
    loaf: number[];
}

interface TopRowRange {
    start: number;
    end: number;
}

interface AnchorSummary {
    idx: number;
    cols: number;
    top: TopRowRange | null;
    atEnd: boolean;
}

interface TestPanelItem {
    key: string;
    fmt: 'static' | 'animated' | 'video';
    included: boolean;
    isLogo?: boolean;
    label?: string;
    emoji?: string;
    copyId?: string | null;
    sourceSets?: string[];
    pack?: number | null;
}

interface TestHoldOrigin {
    index: number;
    pack: number | string | null;
    slot: number;
    anchor?: string;
}

interface TestHoldRun {
    first: string | null;
    last: string | null;
    before: string | null;
    after: string | null;
    slot: number;
    pack?: number | string | null;
    previous?: string | null;
    next?: string | null;
}

interface TestPanelRow {
    sep?: {
        run: number;
        title: string;
        pack: number | null;
        from: number;
        to: number;
        used: number;
        free: number;
        over: number;
    };
    start?: number;
    end?: number;
    indices?: number[];
    top: number;
    h: number;
}

interface Window {
    __net: StubNetState;
    __rejections: string[];
    __plays: number;
    __sent: (kind?: string) => SentCallSummary[];
    __settle: (i: number, status: number, body?: Record<string, unknown>) => void;
    __reorder: (from: number, to: number) => void;
    __unload: () => boolean;
    __topRow: () => TopRowRange | null;
    __anchor: () => AnchorSummary;
    __keepScrolling: (ms: number) => void;
    __animating: () => number;
    __mounted: () => number;
    __excluded: () => string[];
    __dirty: () => boolean;
    __dirtyShown: () => boolean;
    __toggle: (i: number) => void;
    __save: () => void;
    __perf: PerfProbeState;
    __frames: (ms: number) => Promise<number[]>;
    __settled: () => boolean;
    __visibleAnimated: () => number;
    __refOriginFor: (it: TestPanelItem) => TestHoldOrigin;
    __bulkEquivalence: (cases: number, seed: number) => [string, number][];
    __galleryHidden: boolean;
    __galleryScrolling: boolean;
    __galleryTick: number;
    __galleryMoving: () => number;
    __galleryHide: (hidden: boolean) => void;
    __galleryScroll: () => void;
    __galleryAdvance: (elapsed: number) => void;
    __varWrites: number;
    __tick: number;
    __probe: IntersectionObserver;
}

// Panel and gallery top-level globals visible inside page.evaluate / init scripts.
declare const ITEMS: TestPanelItem[];
declare const grid: HTMLElement;
declare const G: { cols: number; cardH: number; sepH: number; gap: number };
declare const rows: TestPanelRow[];
declare const rowOfItem: (number | undefined)[];
declare const gridTop: number;
declare const headerH: number;
declare const carried: Set<string>;
declare const picked: Set<string>;
declare const cards: Map<string, HTMLDivElement>;
declare const holdOrigins: Map<string, TestHoldOrigin>;
declare const holdRuns: Map<string, TestHoldRun>;
declare const scrollThaw: ReturnType<typeof setTimeout> | null;
declare const thaw: ReturnType<typeof setTimeout> | null;
declare const io: IntersectionObserver | null;
declare const zoom: number;
declare const PER_SET: number;
declare let selMode: boolean;
declare let dragKey: string | null;
declare let dragSnap: TestPanelSnapshot | null;
declare let aimedPack: number | null | undefined;
declare let holdDragKeys: Set<string> | null;
declare let pendingOrder: string[] | null;
declare let pendingSel: Record<string, unknown> | null;
declare let orderFlight: number;
declare let selFlight: number;
declare let orderStuck: boolean;
declare let selStuck: boolean;
declare function flushOrder(order: string[]): Promise<boolean>;
declare let ANIM_ON: boolean;
declare let ANIM_ALL: boolean;
declare let ANIM_HOVER: boolean;
declare let swapRaf: number | null;
declare let allocRaf: number | null;
declare let VIDEO_REAL: boolean;
declare let TOK: string;
declare let RM: boolean;
declare let paintFrom: number | null;
declare let paintTo: boolean | null;
declare let strokeSpan: number[];
declare let strokeBase: Set<string> | null;
declare let markPicked: (key: string, on: boolean) => void;
declare let toast: (msg: string) => void;
declare function applyOrder(order: readonly string[]): void;
declare function heldOrder(): string[];
declare function heldPicked(): string[];
declare function orderDirty(): boolean;
declare function applyStroke(j: number): void;
declare function rowAt(y: number): number;
declare function firstVisibleIndex(): number;
declare function moveCarried(slot: number): void;
declare function saveOrder(): void;
declare function selDirty(): boolean;
declare function setCard(it: TestPanelItem): void;
declare function updateCount(): void;
declare function markSelDirty(): void;
declare function packStarts(): {
    starts: { index: number; pack: number | null }[];
    logo?: TestPanelItem;
};
declare function packStartsFor(items: readonly TestPanelItem[]): {
    starts: { index: number; pack: number | null }[];
    logo?: TestPanelItem;
};
declare function setIncludedMany(pairs: readonly [TestPanelItem, boolean][]): void;
declare function setIncluded(
    it: TestPanelItem,
    on: boolean,
    origin?: TestHoldOrigin | null,
    run?: TestHoldRun | null,
): void;
declare function originsFor(items: readonly TestPanelItem[]): Map<string, TestHoldOrigin>;
declare function originFor(it: TestPanelItem, items?: readonly TestPanelItem[]): TestHoldOrigin;
interface TestPanelSnapshot {
    order: string[];
    included: string[];
    packs: [string, number][];
    picked: string[];
    selMode: boolean;
    lastPick: string | null;
    lastHeldPick: string | null;
    lastClickKey: string | null;
    holds: [string, TestHoldOrigin][];
    runs: [string, TestHoldRun][];
    zoom: number;
    anim: boolean;
    animAll: boolean;
    animHover: boolean;
    videoReal: boolean;
    bg: string;
}

declare let past: TestPanelSnapshot[];
declare let future: TestPanelSnapshot[];
declare let pastTopSig: string | null;
declare function updateHistoryButtons(): void;
declare function holdRunsFor(items: readonly TestPanelItem[]): Map<string, TestHoldRun>;
declare function snapshot(): TestPanelSnapshot;
declare function applySnapshot(snap: TestPanelSnapshot, persist?: boolean): void;
declare function remember(snap?: TestPanelSnapshot): void;
declare function undo(): void;
declare function redo(): void;
declare function relayout(): void;
declare function render(): void;
declare function renderHolding(): void;
declare function holdKeys(keys: ReadonlySet<string>, snap?: Record<string, unknown>): void;
declare function unholdKeys(keys: readonly string[]): boolean;
declare function canUnhold(
    keys: readonly string[],
    atDrop?: boolean,
    projected?: TestPanelItem[] | null,
): boolean;
declare function projectUnhold(
    items: readonly TestPanelItem[],
    keys: readonly string[],
    origins: ReadonlyMap<string, TestHoldOrigin>,
    runs?: ReadonlyMap<string, TestHoldRun>,
): TestPanelItem[];
declare function aimAt(j: number, slot?: number): void;
declare function acceptDrop(): boolean;
declare function commitDrag(): void;
declare function endDrag(committed: boolean): void;
declare function runPackAt(index: number, ignore?: ReadonlySet<string>): number | null;
declare function assignedPacks(
    items?: readonly TestPanelItem[],
): Map<string, number | string | null>;
declare function mergeDraft(snap: Record<string, unknown>): {
    merged: Record<string, unknown>;
    kept: number;
    dropped: number;
    added: number;
};
declare function importDraft(text: string): boolean;
declare function setZoom(z: number): void;
declare function setAnimAll(on: boolean): void;
declare function setAnimHover(on: boolean): void;
declare function setVideoReal(on: boolean): void;
declare function applyBg(b: string): void;
declare function applyAnim(): void;
declare function freezeAll(): void;
declare function allocate(): void;
declare function flushUILog(): Promise<void>;
declare function toggleGridCard(key: string, shift: boolean): void;
declare function resetFilters(): void;
declare function filtersActive(): boolean;
