import type { OrcaFrameApi } from 'orca/frame'
import { AGENT_LOGOS } from './ui/agentLogos'
import { PanelController, type FrameBridge } from './ui/controller'
import { mountPanelView } from './ui/render'

declare global {
  interface Window {
    orca: OrcaFrameApi
  }
}

const frameOrca = window.orca

const bridge: FrameBridge = {
  plugin: {
    request: (name, input, options) =>
      frameOrca.plugin.request(
        name as never,
        input as never,
        options as never
      )
  },
  on: (event, handler) =>
    frameOrca.on(event as never, handler as never),
  storage: frameOrca.storage
    ? {
        get: (key) => frameOrca.storage.get(key),
        set: (key, value) => frameOrca.storage.set(key, value as never)
      }
    : undefined
}

const root = document.getElementById('app') ?? (() => {
  const el = document.createElement('div')
  el.id = 'app'
  document.body.appendChild(el)
  return el
})()

const controller = new PanelController(bridge)
const unmount = mountPanelView(root, controller, AGENT_LOGOS)
controller.start()

const themeSub = frameOrca.on('theme', ({ colorScheme }) => {
  document.documentElement.classList.toggle('dark', colorScheme === 'dark')
  document.documentElement.classList.toggle('light', colorScheme === 'light')
})

// Re-check the focused workspace when the panel comes back into view, in case a
// workspace.changed event was missed while it was hidden.
const recheck = () => {
  if (document.visibilityState === 'visible') void controller.checkWorkspace()
}
document.addEventListener('visibilitychange', recheck)
window.addEventListener('focus', recheck)
// Clicking a workspace in Orca's sidebar never focuses this frame, so also re-check when the
// pointer comes back into the panel (throttled in checkWorkspace).
document.documentElement.addEventListener('pointerenter', recheck)

window.addEventListener('beforeunload', () => {
  document.removeEventListener('visibilitychange', recheck)
  window.removeEventListener('focus', recheck)
  document.documentElement.removeEventListener('pointerenter', recheck)
  themeSub.dispose()
  unmount()
  controller.dispose()
})
