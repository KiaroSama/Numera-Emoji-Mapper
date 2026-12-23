export function installPerfProbe(): void {
    window.__perf = { swaps: 0, loaf: [] };
    new MutationObserver(list => {
        window.__perf.swaps += list.length;
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['src'] });
    try {
        new PerformanceObserver(l => {
            for (const e of l.getEntries()) {
                const blocking =
                    'blockingDuration' in e && typeof e.blockingDuration === 'number'
                        ? e.blockingDuration
                        : 0;
                window.__perf.loaf.push(blocking);
            }
        }).observe({ type: 'long-animation-frame', buffered: true });
    } catch {}
    window.__frames = (ms: number): Promise<number[]> =>
        new Promise(done => {
            const out: number[] = [];
            let last = performance.now();
            const end = last + ms;
            const step = (t: number): void => {
                out.push(t - last);
                last = t;
                if (t < end) requestAnimationFrame(step);
                else done(out);
            };
            requestAnimationFrame(step);
        });
    window.__settled = (): boolean => scrollThaw === null && swapRaf === null && allocRaf === null;
    window.__visibleAnimated = (): number =>
        [...document.querySelectorAll('#grid img[data-anim]')].filter(n => {
            const r = n.getBoundingClientRect();
            return r.bottom > headerH && r.top < innerHeight;
        }).length;
}
