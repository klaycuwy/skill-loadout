// Components panel for the Skill Sync T0 probe plugin.
import {
  atom,
  Badge,
  Button,
  Callout,
  CodeView,
  EmptyState,
  Heading,
  KeyValue,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Text,
  type HostError,
  type PanelContext,
  type Tone
} from 'orca'
import type { ProbeResult, ProbeStatus } from './protocol'

const running = atom<boolean>(false)
const lastResult = atom<ProbeResult | null>('lastProbeResult', null, { persist: 'storage' })

let panelSignal: AbortSignal | undefined

function statusTone(status: ProbeStatus): Tone {
  if (status === 'ok') return 'success'
  if (status === 'timeout') return 'warning'
  return 'danger'
}

async function runProbe(): Promise<void> {
  if (read(running)) return
  set(running, true)
  try {
    const result = await plugin.request('probe', undefined, {
      signal: panelSignal,
      timeoutMs: 25_000
    })
    if (!panelSignal?.aborted) {
      set(lastResult, result)
    }
  } catch (err) {
    if (!panelSignal?.aborted) {
      const hostErr = err as Partial<HostError>
      const code = typeof hostErr?.code === 'string' ? hostErr.code : 'request_failed'
      const message = err instanceof Error ? err.message : String(err)
      set(lastResult, {
        ok: false,
        status: code === 'timeout' ? 'timeout' : 'error',
        workspace: null,
        elapsedMs: 0,
        output: '',
        error: { code, message }
      })
    }
  } finally {
    if (!panelSignal?.aborted) {
      set(running, false)
    }
  }
}

export function setup(ctx: PanelContext): () => void {
  panelSignal = ctx.signal
  return () => {
    panelSignal = undefined
  }
}

export default function Panel() {
  const isRunning = read(running)
  const result = read(lastResult)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Skill Sync</Heading>
        {result ? <Badge tone={statusTone(result.status)}>{result.status}</Badge> : null}
      </Row>

      <Row gap="sm" align="center">
        <Button
          variant="solid"
          tone="accent"
          icon="play"
          disabled={isRunning}
          onPress={runProbe}
        >
          Run probe
        </Button>
        {isRunning ? <Spinner label="Running probe" /> : null}
      </Row>

      {!result ? (
        <EmptyState
          icon="terminal"
          title="No probe run yet"
          description="Focus a workspace and press Run probe to test terminal execution."
        />
      ) : (
        <Stack gap="sm">
          {result.error ? (
            <Callout
              tone={result.status === 'timeout' ? 'warning' : 'danger'}
              title={result.error.code}
            >
              <Text>{result.error.message}</Text>
            </Callout>
          ) : null}

          <KeyValue
            label="Last probe result"
            items={[
              {
                label: 'Status',
                value: result.status,
                tone: statusTone(result.status)
              },
              {
                label: 'Workspace',
                value: result.workspace?.name ?? '(none)'
              },
              {
                label: 'Host ID',
                value: result.workspace?.hostId ?? '(none)',
                code: true
              },
              {
                label: 'Path',
                value: result.workspace?.path || '(none)',
                code: true
              },
              {
                label: 'Elapsed',
                value: `${result.elapsedMs} ms`
              },
              ...(typeof result.exitCode === 'number'
                ? [{ label: 'Exit code', value: result.exitCode }]
                : [])
            ]}
          />

          <CodeView
            label={result.ok ? 'Captured output' : 'Last terminal output'}
            code={result.output || '(empty)'}
            wrap
            maxHeight="md"
          />

          {result.diagnostics ? (
            <CodeView label="Diagnostics" code={result.diagnostics} wrap maxHeight="md" />
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}
