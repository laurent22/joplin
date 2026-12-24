# Table editor

The Markdown editor can display tables as interactive widgets, with cells that are edited in place. It is shared between desktop and mobile, and is enabled by the `tableEditingEnabled` editor setting.

## Overview

The note's Markdown is the only source of truth. The widget is a rendering of it, and every edit is written straight back to it.

- The **root editor** is the main CodeMirror editor. It owns the document and the undo history.
- The **session** (`activeCellField`) records which cell is open and its range in the root document. It is part of the root editor state.
- The **cell editor** is a small CodeMirror editor mounted inside the open cell. It has no history of its own, and is created and destroyed to match the session.

Only top-level tables are rendered. Tables nested in a list or blockquote stay as Markdown, since rewriting them would lose their prefixes.

## Editing a cell

1. The cell editor forwards the change to the root editor. Line breaks become `<br>` and pipes are escaped.
2. Transaction filters add any padding needed to keep the columns aligned. This is part of the same transaction, so it is undone together with the edit.
3. The session is updated with the cell's new range.
4. The widget keeps its DOM, so that the cell editor stays focused and IME composition isn't interrupted.

Commands that change the root document directly, such as formatting, go through the same filters. The result is then copied to the cell editor.

Adding, moving or deleting rows and columns is a **structural edit**: the whole table is replaced and the widget is rebuilt.

## Cell editor lifecycle

The session determines which cell should be open. The cell editor plugin waits until CodeMirror has updated the document view, when the widget DOM is available and the plugin can dispatch transactions again.

- If there is no session, the plugin removes the cell editor.
- If the editor is still mounted in the same cell, the plugin synchronises its content and selection with the root editor.
- If the cell has changed or its widget has been rebuilt, the plugin removes the previous editor and mounts a new one in the target cell.
- If the target cell can't be found, the plugin closes the session.

When a selection change or undo/redo opens a cell, the cell editor leaves focus with Find or any control outside the editor that already has it.

## Undo and redo

CodeMirror doesn't run transaction filters on undo and redo. Instead, each table edit stores the open cell and selection from before and after the edit in the history, using `restoreCell`. Undo and redo use it to reopen the right cell.

## Search

Tables stay rendered during search. CodeMirror handles searching, navigation and replacement in the Markdown source. The table editor provides visual feedback for matches within rendered cells and opens the matching cell when possible.

Highlighting is best-effort. Rendered tables and the nested cell editor have different text representations from the Markdown source, so searches that depend on surrounding context may produce different highlights.

### Highlighting

- Visible text is highlighted with the CSS Custom Highlight API, without changing the cell's DOM.
- A match with no visible text, such as a link destination or formatting syntax, tints the innermost rendered element that contains it. If there is no such element, or the API is unavailable, the whole cell is tinted.
- In the open cell, the current match is selected and the others are tinted.
- Matches that extend beyond one cell's content are not highlighted. Navigating to one outlines its first cell.

Closing Find clears the highlights and cell outlines.

### Navigation

Going to a match opens its cell and selects the matching text, while Find keeps the focus. Shortcuts such as F3 also work when Find is closed, and move the focus to the cell.

If the table is read-only or the match spans several cells, no cell is opened. The root editor keeps the selection and, while Find is open, the first matching cell is outlined.

Only one cell can be open at a time, so multi-cursor editing isn't supported inside tables. If a cell is open after using Find's "All" button, closing Find keeps only the selection in that cell.

## Effects and annotations

The extensions communicate using these effects and annotations on root editor transactions. When adding a new kind of table edit, check which ones it needs.

| Name | Set by | Used by | Meaning |
|---|---|---|---|
| `openCellEffect` | Cell navigation, structural edits, `syncActiveCell`, undo/redo | Session, filters, `syncActiveCell` | Opens a cell. Its positions refer to the document after the transaction. |
| `closeCellEffect` | Leaving a table, structural edits, `syncActiveCell`, undo/redo, cell editor | Session, filters, `syncActiveCell` | Closes the open cell. |
| `cellRangeEffect` | Cell editor, layout filter (with `cellEditSpec`) | Session | The exact range of the cell after the edit. If there are several, the last one is used. |
| `cellScopedEdit` | Cell editor, layout filter (with `cellEditSpec`), undo/redo | History, decorations | Outside the open cell, only padding, delimiters or the line after the table changed. The widget's DOM can be kept. |
| `structuralTableEdit` | Structural edits, undo/redo | Session, filters, history, decorations, cell editor | The whole table was replaced. Positions from before the edit must not be mapped through it. |
| `implicitCellOpen` | `syncActiveCell` | Cell editor | The cell was opened because the selection moved into it. It doesn't take focus from Find or from outside the editor. |
| `cellSyncAnnotation` | Cell editor | Session, filters, `syncActiveCell`, IME handling, cell editor | The transaction copies a change between the root and cell editors, and must not be copied back. Also used on the cell editor's own transactions. |
| `restoreCell` | History | History, `syncActiveCell` | The cell and selection to restore on undo and redo. |
| `historySelection` | Undo/redo | Cell editor | The selection to apply once the cell has been reopened. |

## Code

In `packages/editor/CodeMirror`:

- `extensions/rendering/renderTables.ts`: the table widget, and the list of extensions
- `extensions/rendering/tables/activeCellState.ts`: the session, and most of the effects and annotations
- `extensions/rendering/tables/tableSource.ts` and `tableIndex.ts`: find the tables in the document
- `extensions/rendering/tables/cellEditor.ts`: mounts the cell editor and synchronises it with the root editor
- `extensions/rendering/tables/cellText.ts`: converts between Markdown and the text shown in the cell editor
- `extensions/rendering/tables/syncActiveCell.ts`: opens a cell when the selection moves into a table
- `extensions/rendering/tables/tableTransactionFilters.ts`: escapes cell content and aligns the columns
- `extensions/rendering/tables/tableHistoryExtension.ts`: restores the open cell on undo and redo
- `extensions/rendering/tables/tableDecorationField.ts`: creates the widgets and decides when their DOM can be kept
- `extensions/rendering/tables/tableSearchExtension.ts`: shows search matches inside tables
- `utils/markdown/tableUtils.ts`: parses, edits and serialises tables, without depending on CodeMirror
