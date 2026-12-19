// Click either id to copy it. Nothing else on this page reacts to a click:
// it is a record, not an editor.
type GalleryBackdrop = "checker" | "light" | "dark" | "gray";

const copyTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
function brieflyMark(element: Element, name: string): void {
    const existing = copyTimers.get(element);
    if (existing !== undefined) clearTimeout(existing);
    element.classList.add(name);
    copyTimers.set(
        element,
        setTimeout(() => {
            element.classList.remove(name);
            copyTimers.delete(element);
        }, 700),
    );
}
document.addEventListener("click", (e: MouseEvent) => {
    if (!(e.target instanceof Element)) return;
    const el = e.target.closest(".id");
    if (!(el instanceof HTMLElement) || !navigator.clipboard || !el.dataset.id) return;
    const card = el.closest(".card");
    if (!card) return;
    navigator.clipboard.writeText(el.dataset.id).then(
        () => {
            brieflyMark(el, "hit");
            brieflyMark(card, "copied");
        },
        () => {},
    );
});

// --- media gating, ported from the curate panel -------------------------- //
// A roster can hold 200 cards, most of them animated. Decoding all of them at
// once is what made this page heavy, so every animated card starts on its STILL
// and only what is actually on screen is swapped to the moving version. The two
// URIs are both inline, so a swap costs no request.
const rmQuery = matchMedia("(prefers-reduced-motion: reduce)");
let RM = rmQuery.matches;
let ANIM_ON = false;
try {
    ANIM_ON = localStorage.getItem("rosterAnim") !== "0";
} catch {
    ANIM_ON = true;
}

// Observes the CARD rather than the media inside it: the card is the element
// carrying content-visibility, so it is the one the browser is already deciding
// about. (An earlier note here blamed content-visibility for the observer never
// firing during testing -- that was wrong. The test browser reported
// visibilityState "hidden" with innerHeight 0, where nothing intersects
// anything and no animation SHOULD start. Same gating as the curate panel.)
const cards = (): NodeListOf<Element> => document.querySelectorAll(".card");
const mediaIn = (card: Element): Element | null =>
    card.querySelector("img[data-anim], video[data-play]");
function play(v: HTMLVideoElement, on: boolean): void {
    try {
        if (on) {
            const q = v.play();
            if (q) q.catch(() => {});
        } else {
            v.pause();
        }
    } catch {}
}
function mayAnimate(): boolean {
    return ANIM_ON && !RM && !document.hidden && thaw === null;
}
function setLive(n: Element | null, live: boolean): void {
    const active = live && mayAnimate();
    if (n instanceof HTMLVideoElement) {
        play(n, active);
        return;
    }
    if (!(n instanceof HTMLImageElement)) return;
    const want = active ? n.dataset.anim : n.dataset.still;
    if (want && n.getAttribute("src") !== want) n.src = want;
}
function freezeAll(): void {
    cards().forEach((c) => setLive(mediaIn(c), false));
}
const io = window.IntersectionObserver
    ? new IntersectionObserver(
          (es) => {
              for (const e of es) setLive(mediaIn(e.target), e.isIntersecting && ANIM_ON && !RM);
          },
          { root: null, rootMargin: "0px" },
      )
    : null;

function applyAnim(): void {
    const b = document.getElementById("anim");
    b?.setAttribute("aria-pressed", ANIM_ON ? "true" : "false");
    const label = document.getElementById("animLabel");
    if (label) label.textContent = "Animation: " + (ANIM_ON ? "On" : "Off");
    if (!mayAnimate()) {
        freezeAll();
        return;
    }
    cards().forEach((c) => {
        if (io) {
            io.unobserve(c);
            io.observe(c);
        }
    });
}
// Scrolling is the one moment the decoding buys nothing: the frames go past too
// fast to read while the compositor is already busy.
let thaw: ReturnType<typeof setTimeout> | null = null;
rmQuery.addEventListener("change", (e: MediaQueryListEvent) => {
    RM = e.matches;
    applyAnim();
});
addEventListener(
    "scroll",
    () => {
        if (RM) return;
        if (thaw === null) freezeAll();
        else clearTimeout(thaw);
        thaw = setTimeout(() => {
            thaw = null;
            applyAnim();
        }, 180);
    },
    { passive: true },
);
document.addEventListener("visibilitychange", () => {
    if (document.hidden) freezeAll();
    else applyAnim();
});

document.getElementById("anim")?.addEventListener("click", () => {
    ANIM_ON = !ANIM_ON;
    try {
        localStorage.setItem("rosterAnim", ANIM_ON ? "1" : "0");
    } catch {}
    applyAnim();
});

// --- the other view-only controls ---------------------------------------- //
const BGS: readonly GalleryBackdrop[] = ["checker", "light", "dark", "gray"];
const BGLABEL: Record<GalleryBackdrop, string> = {
    checker: "Checker",
    light: "Light",
    dark: "Dark",
    gray: "Gray",
};
function isGalleryBackdrop(value: string): value is GalleryBackdrop {
    return value === "checker" || value === "light" || value === "dark" || value === "gray";
}
function applyBg(b: GalleryBackdrop): void {
    BGS.forEach((x) => document.body.classList.remove("bg-" + x));
    document.body.classList.add("bg-" + b);
    const button = document.getElementById("bg");
    if (button) button.textContent = "Backdrop: " + BGLABEL[b];
    try {
        localStorage.setItem("rosterBg", b);
    } catch {}
}
document.getElementById("bg")?.addEventListener("click", () => {
    const cur = BGS.find((x) => document.body.classList.contains("bg-" + x)) ?? "checker";
    applyBg(BGS[(BGS.indexOf(cur) + 1) % BGS.length]);
});
// scrollTo, not scrollIntoView: the latter aligns with the viewport top, which
// sits behind the sticky header, so Top stopped one header short.
document
    .getElementById("top")
    ?.addEventListener("click", () => scrollTo({ top: 0, behavior: RM ? "auto" : "smooth" }));
document
    .getElementById("bot")
    ?.addEventListener("click", () =>
        scrollTo({ top: document.body.scrollHeight, behavior: RM ? "auto" : "smooth" }),
    );

let saved = "checker";
try {
    saved = localStorage.getItem("rosterBg") || "checker";
} catch {}
applyBg(isGalleryBackdrop(saved) ? saved : "checker");
applyAnim();
