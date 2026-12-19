export function installBrowserStub(): void {
    window.__net = { calls: [], pingOk: true, passthrough: false };
    window.__rejections = [];
    window.__plays = 0;
    addEventListener("unhandledrejection", (e: PromiseRejectionEvent) =>
        window.__rejections.push(String(e.reason)),
    );
    const _play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement): Promise<void> {
        window.__plays++;
        return _play.call(this);
    };
    const _fetch = window.fetch.bind(window);
    window.fetch = function (u: RequestInfo | URL, o?: RequestInit): Promise<Response> {
        const s = String(u);
        if (window.__net.passthrough) return _fetch(u, o);
        if (s.indexOf("/api/ping") >= 0) {
            return window.__net.pingOk
                ? Promise.resolve({
                      ok: true,
                      status: 200,
                      json: () => Promise.resolve({ ok: true }),
                  } as Response)
                : Promise.reject(new TypeError("offline"));
        }
        if (s.indexOf("/api/order") >= 0 || s.indexOf("/api/save") >= 0) {
            const rawBody = typeof o?.body === "string" ? o.body : "{}";
            const rec: StubNetCall = {
                path: s,
                body: JSON.parse(rawBody) as Record<string, unknown>,
                settled: false,
            };
            rec.p = new Promise<Response>((res, rej) => {
                rec.res = res;
                rec.rej = rej;
            });
            window.__net.calls.push(rec);
            return rec.p;
        }
        return _fetch(u, o);
    };
    window.__sent = (kind?: string): SentCallSummary[] =>
        window.__net.calls
            .map((c, i) => ({ i, path: c.path, body: c.body, settled: c.settled }))
            .filter((c) => !kind || c.path.indexOf(kind) >= 0);
    window.__settle = (i: number, status: number, body?: Record<string, unknown>): void => {
        const rec = window.__net.calls[i];
        rec.settled = true;
        if (status === 0) rec.rej?.(new TypeError("network"));
        else {
            const order = Array.isArray(rec.body.order) ? rec.body.order : [];
            rec.res?.({
                ok: status < 300,
                status,
                json: () =>
                    Promise.resolve({
                        ok: status < 300,
                        count: order.length,
                        included: 1,
                        excluded: 1,
                        error: "refused",
                        ...body,
                    }),
            } as Response);
        }
    };
    // The exact pair of statements a drop runs: the model moves, then the order is
    // queued. Driving them directly is what makes an interleaving deterministic;
    // `test_F01_a_real_drag...` proves the same path through the real gesture.
    window.__reorder = (from: number, to: number): void => {
        carried.clear();
        carried.add(ITEMS[from].key);
        moveCarried(to);
        carried.clear();
        saveOrder();
    };
    window.__unload = (): boolean => {
        const e = new Event("beforeunload", { cancelable: true });
        dispatchEvent(e);
        return e.defaultPrevented;
    };
    window.__topRow = (): TopRowRange | null => {
        let r = rowAt(scrollY + headerH - gridTop);
        while (r < rows.length && rows[r].sep) r++;
        if (r >= rows.length) return null;
        const row = rows[r];
        return row.start !== undefined && row.end !== undefined
            ? { start: row.start, end: row.end }
            : null;
    };
    window.__anchor = (): AnchorSummary => ({
        idx: firstVisibleIndex(),
        cols: G.cols,
        top: window.__topRow(),
        atEnd: Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 1,
    });
    // A real flick keeps firing scroll events, which keeps the freeze window open;
    // one scrollBy closes it in 180 ms, long before an observer round trip.
    window.__keepScrolling = (ms: number): void => {
        const end = performance.now() + ms;
        const step = (): void => {
            scrollBy(0, 50);
            if (performance.now() < end) requestAnimationFrame(step);
        };
        step();
    };
    window.__animating = (): number =>
        [...document.querySelectorAll<HTMLImageElement>("#grid img[data-anim]")].filter(
            (n) => n.getAttribute("src") === n.dataset.anim,
        ).length;
    window.__mounted = (): number => document.querySelectorAll("#grid img[data-anim]").length;
    // Selection state, for the queue suite: what the page shows, what it has been
    // told the server holds, and whether it is advertising the difference.
    window.__excluded = (): string[] =>
        ITEMS.filter((x) => !x.isLogo && !x.included).map((x) => x.key);
    window.__dirty = (): boolean => selDirty();
    window.__dirtyShown = (): boolean =>
        document.getElementById("save")?.classList.contains("dirty") ?? false;
    window.__toggle = (i: number): void => {
        ITEMS[i].included = !ITEMS[i].included;
        setCard(ITEMS[i]);
        updateCount();
        markSelDirty();
    };
    window.__save = (): void => {
        document.getElementById("save")?.click();
    };
}
