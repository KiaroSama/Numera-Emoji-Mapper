//! The sole reviewed motion-gate delta from the independent frozen gallery HTML.

pub fn with_reviewed_motion_gate(expected: &str) -> String {
    // Preserve the frozen fixture and every unrelated byte. Both full-page
    // parity consumers use these literal transitions, never current assets.
    let mut expected = expected.to_owned();
    for (before, after) in [
        (
            "document.addEventListener('click', e => {\n  const el = e.target.closest('.id');\n  if (!el || !navigator.clipboard) return;\n  const text = el.dataset.id || '';\n  if (!text) return;\n  navigator.clipboard.writeText(text).then(() => {\n    const card = el.closest('.card');\n    el.classList.add('hit'); card.classList.add('copied');\n    setTimeout(() => { el.classList.remove('hit'); card.classList.remove('copied'); }, 700);\n  }, () => {});\n});",
            "const copyTimers = new WeakMap();\nfunction brieflyMark(element, name) {\n  clearTimeout(copyTimers.get(element));\n  element.classList.add(name);\n  copyTimers.set(element, setTimeout(() => {\n    element.classList.remove(name);\n    copyTimers.delete(element);\n  }, 700));\n}\ndocument.addEventListener('click', e => {\n  if (!(e.target instanceof Element)) return;\n  const el = e.target.closest('.id');\n  if (!(el instanceof HTMLElement) || !navigator.clipboard || !el.dataset.id) return;\n  const card = el.closest('.card');\n  if (!card) return;\n  navigator.clipboard.writeText(el.dataset.id).then(() => {\n    brieflyMark(el, 'hit');\n    brieflyMark(card, 'copied');\n  }, () => {});\n});",
        ),
        (
            "const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;",
            "const rmQuery = matchMedia('(prefers-reduced-motion: reduce)');\nlet RM = rmQuery.matches;",
        ),
        (
            "function setLive(n, live) {\n  if (!n) return;\n  if (n.dataset.play) { play(n, live); return; }\n",
            "function mayAnimate() {\n  return ANIM_ON && !RM && !document.hidden && thaw === null;\n}\nfunction setLive(n, live) {\n  live = live && mayAnimate();\n  if (n instanceof HTMLVideoElement) { play(n, live); return; }\n  if (!(n instanceof HTMLImageElement)) return;\n",
        ),
        (
            "  b.setAttribute('aria-pressed', ANIM_ON ? 'true' : 'false');\n  document.getElementById('animLabel').textContent = 'Animation: ' + (ANIM_ON ? 'On' : 'Off');\n  if (!ANIM_ON || RM) { freezeAll(); return; }\n",
            "  b?.setAttribute('aria-pressed', ANIM_ON ? 'true' : 'false');\n  const label = document.getElementById('animLabel');\n  if (label) label.textContent = 'Animation: ' + (ANIM_ON ? 'On' : 'Off');\n  if (!mayAnimate()) { freezeAll(); return; }\n",
        ),
        (
            "let thaw = null;\naddEventListener('scroll', () => {\n  if (!ANIM_ON || RM) return;\n",
            "/** @type {number | null} */\nlet thaw = null;\nrmQuery.addEventListener('change', e => { RM = e.matches; applyAnim(); });\naddEventListener('scroll', () => {\n  if (RM) return;\n",
        ),
        (
            "document.getElementById('anim').addEventListener('click', () => {",
            "document.getElementById('anim')?.addEventListener('click', () => {",
        ),
        (
            "  document.getElementById('bg').textContent = 'Backdrop: ' + BGLABEL[b];\n  try { localStorage.setItem('rosterBg', b); } catch (_) {}\n}\ndocument.getElementById('bg').addEventListener('click', () => {",
            "  const button = document.getElementById('bg');\n  if (button) button.textContent = 'Backdrop: ' + BGLABEL[b];\n  try { localStorage.setItem('rosterBg', b); } catch (_) {}\n}\ndocument.getElementById('bg')?.addEventListener('click', () => {",
        ),
        (
            "document.getElementById('top').addEventListener('click',\n  () => scrollTo({ top: 0, behavior: 'smooth' }));\ndocument.getElementById('bot').addEventListener('click',\n  () => scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }));",
            "document.getElementById('top')?.addEventListener('click',\n  () => scrollTo({ top: 0, behavior: RM ? 'auto' : 'smooth' }));\ndocument.getElementById('bot')?.addEventListener('click',\n  () => scrollTo({ top: document.body.scrollHeight, behavior: RM ? 'auto' : 'smooth' }));",
        ),
    ] {
        assert_eq!(
            expected.matches(before).count(),
            1,
            "frozen gallery motion transition must match exactly once"
        );
        expected = expected.replacen(before, after, 1);
    }
    expected
}
