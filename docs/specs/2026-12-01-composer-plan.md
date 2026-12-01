# Composer improvements: plan

Spec: `docs/specs/2026-12-01-composer.md`. Composer.tsx is touched by most UI tasks, so those run in order in
this session. The daemon task (T1) runs in parallel in a subagent, because it touches different files.

| Id | Task | Main files |
|---|---|---|
| T1 | Daemon: `initialize` → commands; `session.commands` event + snapshot; `GET /api/projects/:id/commands` (cache per cwd + probe) | `daemon/src/runner/cli.ts`, `runner/types.ts`, `sessions/manager.ts`, `http/server.ts`, `shared/src/index.ts`, `fake-claude`, daemon tests, `ui/src/api.ts`, `ui/src/state/reduce.ts`+`store.ts` (commands slice only) |
| T4 | Auto-grow + keep typing while sending (#1, #4) | `Composer.tsx`, `styles.css` |
| T5 | Prompt history ↑/↓ (#5) | `Composer.tsx`, new `components/composerHistory.ts` |
| T2 | Slash popup from CLI commands, fuzzy, Tab (#2) | `Composer.tsx`, new `components/ComposerPopup.tsx` |
| T3 | `@` file mentions (#3) | `Composer.tsx`, `ComposerPopup.tsx`, reuse `files/fuzzy.ts` `rankFiles`, `Api.fsFiles` |
| T9 | Long-paste collapse + size counter (#12) | `Composer.tsx`, new `components/pasteBlocks.ts`, `state/draft.ts` |
| T7 | Draft images + paste blocks in IndexedDB (#7) | `state/draft.ts` (+ new `state/draftStore.ts`) |
| T6 | Drag & drop images / file paths (#6) | `Composer.tsx`, `desktop/src/preload.ts`, `styles.css` |
| T8 | "Đã xếp hàng" tag for messages sent while running (#9) | `state/reduce.ts`, `Transcript.tsx`, `Composer.tsx` hint |

Strings go through `t()` (`shared/src/i18n`), both vi and en.

## Verification
- `pnpm --filter @af/ui test`, `pnpm --filter @af/daemon test`, `pnpm typecheck`.
- Manual run of the app (dev): type a long prompt, `/` shows skills, `@` shows files, ↑ recalls, drop an image,
  reload keeps image + pasted block, send during a running turn shows the queued tag.
