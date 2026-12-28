import { useEffect, useLayoutEffect, useRef } from 'react'

// Marks the heading that takes focus when its screen opens.
export const SCREEN_TITLE_PROPS = { 'data-screen-title': '', tabIndex: -1 } as const

const SCREEN_TARGETS = ['main [data-screen-title]', 'main tbody tr[tabindex="0"]']
const DIALOG = '[role="dialog"], [role="alertdialog"]'

const isFocusLost = (): boolean =>
  document.activeElement === null || document.activeElement === document.body

// A new screen's own title, or a list's current row, so a keyboard user carries on from there and
// a screen reader says where they are.
function focusScreen(): void {
  for (const selector of SCREEN_TARGETS) {
    const target = document.querySelector<HTMLElement>(selector)
    if (target) return target.focus()
  }
}

// A collapsed sidebar's controls are still in the page, but inert and hidden.
const canTakeFocus = (element: HTMLElement): boolean =>
  element.checkVisibility({ visibilityProperty: true }) &&
  !element.matches(':disabled') &&
  element.closest('[inert]') === null

function containsDialog(node: Node): boolean {
  return node instanceof Element && (node.matches(DIALOG) || node.querySelector(DIALOG) !== null)
}

// Keeps a keyboard user from being dropped at the top of the window, for the main sheet's screens.
// - A new screen: the control that opened it left with the old one, taking focus with it.
// - A closed dialog: Radix hands focus back only to a dialog's own trigger, and most dialogs here
//   are opened by state and have none. This returns to what was last used, or to the new screen
//   when the dialog led somewhere.
// `screenKey` also changes when someone picks a list's filter: a dialog's focus trap undoes the focus
// the filtered list takes, so only the changed key says that closing it should lead to the list.
export function useScreenFocus(screenKey: string): void {
  const recent = useRef<HTMLElement[]>([])
  const focusedScreen = useRef(screenKey)

  // A list has already focused its row by now, and an open dialog keeps focus until it closes.
  useLayoutEffect(() => {
    if (focusedScreen.current === screenKey) return
    focusedScreen.current = screenKey
    // What still has focus, such as the rail button that opened this screen, stays a place to return.
    recent.current = recent.current.filter((element) => element === document.activeElement)
    if (isFocusLost()) focusScreen()
  }, [screenKey])

  useEffect(() => {
    const remember = (event: FocusEvent): void => {
      const target = event.target as HTMLElement
      // Bounded by the page itself, not by a count, which a long visit to a dialog could use up.
      recent.current = [
        target,
        ...recent.current.filter((element) => element !== target && element.isConnected)
      ]
    }
    const restore = (): void => {
      if (!isFocusLost()) return
      const previous = recent.current.find(canTakeFocus)
      if (previous) previous.focus()
      else focusScreen()
    }
    // Dialogs are portalled straight into the body, so its own children are all there is to watch.
    const observer = new MutationObserver((mutations) => {
      const closed = mutations.some((mutation) => [...mutation.removedNodes].some(containsDialog))
      if (closed) window.setTimeout(restore, 0)
    })
    document.addEventListener('focusin', remember)
    observer.observe(document.body, { childList: true })
    return () => {
      document.removeEventListener('focusin', remember)
      observer.disconnect()
    }
  }, [])
}
