/**
 * Trimmed `@deepseek-ai/dsh-client-ui-primitives` entry for the standalone
 * workbench bundle.
 *
 * The upstream package ships one `lib/index.js` that also initialises the
 * markdown renderer, KaTeX and the Shiki syntax highlighter. The workbench only
 * uses icons, the shared `Menu` and `writeClipboard`, so importing that barrel
 * pulled ~1 MB of unused rendering code (and every lazy language chunk) into
 * the first workbench page. The Vite config aliases the bare package specifier
 * to this file; subpath imports inside it still resolve to the upstream source.
 *
 * Add new re-exports here when the workbench starts using another primitive.
 * (Client source keeps importing the official package, so `tsc`/tests still
 * typecheck against the upstream declarations.)
 */
export * from '@deepseek-ai/dsh-client-ui-primitives/src/icons/index.tsx'
export { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/src/Menu.tsx'
export { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/src/clipboard.ts'
