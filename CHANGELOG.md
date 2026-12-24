# Changelog

## 0.2.0 — 2026-12-24

### Added

- Rewind button and highlighting of the chosen answer in the story preview (thanks @gr0grig)
- Preview, visualizer and statistics panels are restored after restarting VS Code (thanks @gr0grig)

### Fixed

- INCLUDE now works in preview, compile and diagnostics, including nested files ([#1](https://github.com/youichi-uda/ink-vscode/issues/1))
- `ink.mainFile` is now used; it can be absolute or relative to the workspace folder
- `ink.outputDirectory` is now resolved in the workspace folder of the story
- Errors show the real message in the file and line they belong to, and are updated when an included file or `ink.mainFile` changes
- An empty included file no longer blocks Compile to JSON
- Branch visualizer did not load at all (thanks @gr0grig)
- Included files disappeared from the graph after a few minutes
- Knots reached through INCLUDE were marked unreachable
- The Variables table in the preview was always empty (thanks @gr0grig)

## 0.1.0 — 2026-03-15

Initial release.

### Features

- Syntax highlighting for `.ink` and `.ink2` files
- LSP-based language server with IntelliSense, Go to Definition, Find All References, Rename, and Hover
- Real-time diagnostics via inkjs compiler
- Interactive story preview with choice selection, variable watch, and knot jumping
- Branch visualizer (interactive story graph with dead code detection)
- Statistics panel (word count, playtime estimation, unused variable detection)
- Sidebar with Story Outline and Variables & Lists views
- Code folding for knots, stitches, conditional blocks, and comments
- 16 code snippets for common Ink patterns
- Compile to JSON
- Export localization to CSV
- Multi-file project support via INCLUDE
