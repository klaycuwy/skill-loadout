// Minimal Skill Sync panel: shows the resolved target and the raw `skills.list` answer.
import {
  atom,
  Button,
  Callout,
  CodeView,
  Heading,
  KeyValue,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  type HostError,
  type PanelContext
} from 'orca'
import type { SkillsResponse } from './protocol'

const busy = atom<boolean>(false)
const latest = atom<SkillsResponse | null>(null)
const listing = atom<SkillsResponse | null>(null)

let panelSignal: AbortSignal | undefined

function failure(err: unknown): SkillsResponse {
  const code = (err as Partial<HostError>)?.code
  return {
    ok: false,
    target: null,
    error: {
      code: typeof code === 'string' ? code : 'request_failed',
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

async function request(name: 'skills.target' | 'skills.list'): Promise<void> {
  if (read(busy)) return
  const signal = panelSignal
  set(busy, true)
  let response: SkillsResponse
  try {
    // The worker gives up on a command after 45 s and then closes its terminal.
    response = await plugin.request(name, undefined, { signal, timeoutMs: 60_000 })
  } catch (err) {
    response = failure(err)
  }
  if (signal?.aborted) return
  set(latest, response)
  if (name === 'skills.list') set(listing, response)
  set(busy, false)
}

export function setup(ctx: PanelContext): () => void {
  panelSignal = ctx.signal
  void request('skills.target')
  return () => {
    panelSignal = undefined
  }
}

export default function Panel() {
  const isBusy = read(busy)
  const response = read(latest)
  const list = read(listing)
  const target = response?.target

  return (
    <Stack gap="md">
      <Heading level={2}>Skill Sync</Heading>

      {target ? (
        <KeyValue
          label="Target"
          items={[
            { label: 'Workspace', value: target.name || '(unnamed)' },
            { label: 'Path', value: target.path || '(unknown)', code: true },
            {
              label: 'Server',
              value:
                target.location === 'local'
                  ? 'this computer'
                  : (target.environmentName ?? '(not resolved)')
            }
          ]}
        />
      ) : null}

      {response?.error ? (
        <Callout tone="danger" title={response.error.code}>
          {response.error.message}
        </Callout>
      ) : null}

      <Row gap="sm" align="center">
        <Button
          variant="solid"
          tone="accent"
          disabled={isBusy}
          onPress={() => request('skills.list')}
        >
          List skills
        </Button>
        <Button disabled={isBusy} onPress={() => request('skills.target')}>
          Refresh target
        </Button>
        {isBusy ? <Spinner label="Working" /> : null}
      </Row>

      {list ? (
        <CodeView label="skills.list result" code={JSON.stringify(list, null, 2)} wrap maxHeight="lg" />
      ) : null}
    </Stack>
  )
}
