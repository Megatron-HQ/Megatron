// How the tests find things on screen: by the names people see or hear.
export const button = (scope, name) => scope.getByRole('button', { name, exact: true })
export const text = (scope, value) => scope.getByText(value, { exact: true })
export const row = (window, name) =>
  window.locator('tbody tr').filter({ has: window.getByText(name, { exact: true }) })

// Usage has its own Skills and MCP servers buttons, so the rail is named.
export const openSection = (window, name) =>
  button(window.getByLabel('Main navigation'), name).click()

export async function openRow(window, section, name) {
  await openSection(window, section)
  await row(window, name).click()
}

export async function openFolderSettings(window) {
  await button(window, 'Settings').click()
  await text(window.getByLabel('Settings sections'), 'Claude Code').click()
}
