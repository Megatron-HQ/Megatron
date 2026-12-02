const IS_MAC = window.api?.platform === 'darwin'

export const SIDEBAR_SHORTCUT_LABEL = IS_MAC ? '⌘B' : 'Ctrl+B'
export const SIDEBAR_SHORTCUT_ARIA = IS_MAC ? 'Meta+B' : 'Control+B'

const TEXT_ENTRY_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

// Cmd/Ctrl+B, but never while the user is typing (where it may mean bold) or holding the key.
export function isSidebarShortcut(event: KeyboardEvent): boolean {
  if (event.repeat || event.shiftKey || event.altKey) return false
  if (!(IS_MAC ? event.metaKey : event.ctrlKey)) return false
  if (event.key.toLowerCase() !== 'b') return false
  return !(event.target instanceof Element && event.target.closest(TEXT_ENTRY_SELECTOR))
}
