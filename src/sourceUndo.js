// Undo history of the Haskell source text: the one history behind the
// toolbar's ↶ / ↷, Ctrl/⌘ Z and graph edits. Typing that follows typing within
// `mergeMs` is one step (as an editor groups keystrokes); a graph edit, a
// template, an undo… is always a step of its own.
export function createTextHistory(initial, { limit = 200, mergeMs = 1000, now = () => Date.now() } = {}) {
  let entries = [initial], index = 0, lastTyped = -Infinity
  return {
    get text() { return entries[index] },
    get canUndo() { return index > 0 },
    get canRedo() { return index < entries.length - 1 },
    /** Record `text` as the newest state; `typing` steps close in time merge into one. */
    push(text, { typing = false } = {}) {
      if (text === entries[index]) return
      const time = now()
      const merge = typing && time - lastTyped < mergeMs && index > 0 && index === entries.length - 1
      lastTyped = typing ? time : -Infinity
      entries = entries.slice(0, index + 1)
      if (merge) entries[index] = text
      else { entries.push(text); index++ }
      if (entries.length > limit) { entries = entries.slice(entries.length - limit); index = entries.length - 1 }
    },
    undo() { if (index > 0) { index--; lastTyped = -Infinity } return entries[index] },
    redo() { if (index < entries.length - 1) { index++; lastTyped = -Infinity } return entries[index] },
    reset(text) { entries = [text]; index = 0; lastTyped = -Infinity },
  }
}
