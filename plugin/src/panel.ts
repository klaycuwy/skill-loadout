import type { OrcaFrameApi } from 'orca/frame'
import { PanelController, type FrameBridge } from './ui/controller'
import { mountPanelView, type AgentAssets } from './ui/render'

declare global {
  interface Window {
    orca: OrcaFrameApi
  }
}

const agentAssets: AgentAssets = {
  claude: new URL('../assets/agents/claude.png', import.meta.url).href,
  antigravity: new URL('../assets/agents/antigravity.png', import.meta.url).href,
  codebuddy: new URL('../assets/agents/codebuddy.svg', import.meta.url).href,
  codex: new URL('../assets/agents/codex.png', import.meta.url).href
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
const unmount = mountPanelView(root, controller, agentAssets)
controller.start()

const themeSub = frameOrca.on('theme', ({ colorScheme }) => {
  document.documentElement.classList.toggle('dark', colorScheme === 'dark')
  document.documentElement.classList.toggle('light', colorScheme === 'light')
})

window.addEventListener('beforeunload', () => {
  themeSub.dispose()
  unmount()
  controller.dispose()
})
