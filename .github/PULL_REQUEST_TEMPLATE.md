<!--
  Numera Emoji Mapper is free software under the GNU GPL v3 or later. Contributions are
  accepted under those same terms; you keep the copyright in what you write.
-->

## Summary

Describe what this change does and why.

## Related issue

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactor / maintenance
- [ ] Documentation

## Checklist

- [ ] I have the right to submit this change and offer it under GPL-3.0-or-later.
- [ ] No secrets, tokens, API keys, or `.env` values are included.
- [ ] Code comments and docs are in English and match the existing style.
- [ ] Relevant Rust format, Clippy and guarded test checks pass; exact commands and limits are recorded.
- [ ] Original test identities, categories and fault variants remain covered.
- [ ] Browser changes: strict TypeScript compiles cleanly (`assets/tsconfig.{panel,gallery,tests}.json`) and the real Chromium suite passes. Launcher changes: `node --test assets/tests/launcher-process.ts` passes.
- [ ] Worker changes: `npm run typecheck --prefix worker`, `npm test --prefix worker`, and `npm run test:workerd --prefix worker` pass.
- [ ] Relevant workflow was tested with owned fixtures (general / crypto-coin), or limits are noted.
- [ ] CI results refer to this exact source revision; pending checks are identified.
