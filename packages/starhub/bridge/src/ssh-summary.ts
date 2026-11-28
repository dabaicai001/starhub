import { randomUUID } from 'node:crypto'
import type { JsonRpcTransportPeer } from '@deepseek-ai/dsh-sdk-protocol'

export const SSH_SUMMARY_SERVICE = 'starhub-ssh-summary'
const MAX_BYTES = 8192
const PREFIX = 'starhub-summary:'
const REMOTE_FILE = String.raw`set -eu
case "$HOME" in /*) ;; *) exit 1;; esac
umask 077
dir="$HOME/.starhub"
[ ! -L "$dir" ] && mkdir -p "$dir" && [ -d "$dir" ] && [ ! -L "$dir" ] || exit 1
file="$dir/server-profile.json"
read_current() {
  [ ! -L "$file" ] || return 1
  if [ -f "$file" ]; then
    head -c 8193 "$file" | base64 | tr -d '\r\n'
  elif [ ! -e "$file" ]; then
    printf '%s' missing
  else
    return 1
  fi
}
case "$1" in
  read)
    current=$(read_current) || exit 1
    printf '\nstarhub-summary:%s\n' "$current"
    ;;
  write)
    lock="$dir/.server-profile.lock"
    mkdir "$lock" 2>/dev/null || exit 1
    trap 'rm -f "$lock/new"; rmdir "$lock"' EXIT
    trap 'exit 1' HUP INT TERM
    current=$(read_current) || exit 1
    if [ "$current" != "$2" ]; then
      printf '\nstarhub-summary:conflict\n'
      exit 0
    fi
    printf '%s' "$3" > "$lock/new"
    mv -f "$lock/new" "$file"
    printf '\nstarhub-summary:saved\n'
    ;;
  *) exit 1;;
esac`

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

/** One exact workbench connection, invalidated on disconnect or a new connect attempt. */
export interface SshSummaryConnection {
  readonly assetId: string
  readonly terminalSessionId: string
  read(signal?: AbortSignal): Promise<string | null>
  write(expected: string | null, document: string, signal?: AbortSignal): Promise<boolean>
}

/** Host-only lifecycle and bounded file access for the optional user profile plugin. */
export interface SshSummaryService {
  list(): readonly SshSummaryConnection[]
  get(assetId: string, terminalSessionId: string): SshSummaryConnection | undefined
  subscribe(listener: (connection: SshSummaryConnection) => void): () => void
}

/** Wrap successful SSH connects without making terminal startup wait for user-profile I/O. */
export function observeSshConnections(sidecar: JsonRpcTransportPeer) {
  const connections = new Map<string, SshSummaryConnection>()
  const attempts = new Map<string, symbol>()
  const listeners = new Set<(connection: SshSummaryConnection) => void>()
  const service: SshSummaryService = {
    list: () => [...connections.values()],
    get(assetId, id) {
      const connection = connections.get(id)
      return connection?.assetId === assetId ? connection : undefined
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }

  function makeConnection(assetId: string, id: string): SshSummaryConnection {
    async function exec(args: readonly string[], signal?: AbortSignal): Promise<string> {
      signal?.throwIfAborted()
      if (connections.get(id) !== connection) throw new Error('SSH connection changed')
      const execId = randomUUID()
      const abort = () => { try { sidecar.notify('starhub/exec.abort', { execId }) } catch { /* closed */ } }
      const deadline = AbortSignal.timeout(6500)
      const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline
      bounded.addEventListener('abort', abort, { once: true })
      try {
        const command = ['sh -c', quote(REMOTE_FILE), 'starhub-summary', ...args.map(quote)].join(' ')
        const output = await sidecar.request('ui.ssh_exec', { id, command, timeoutSec: 5, execId }, bounded)
        if (connections.get(id) !== connection || typeof output !== 'string') throw new Error('SSH summary unavailable')
        const result = output.trimEnd().split(/\r?\n/u).at(-1)
        if (!result?.startsWith(PREFIX)) throw new Error('SSH summary unavailable')
        return result.slice(PREFIX.length)
      } finally {
        bounded.removeEventListener('abort', abort)
      }
    }

    const connection: SshSummaryConnection = {
      assetId,
      terminalSessionId: id,
      async read(signal) {
        const result = await exec(['read'], signal)
        if (result === 'missing') return null
        if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(result)) throw new Error('Invalid SSH summary encoding')
        const bytes = Buffer.from(result, 'base64')
        if (bytes.length > MAX_BYTES || bytes.toString('base64') !== result) throw new Error('Invalid SSH summary size')
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      },
      async write(expected, document, signal) {
        if (Buffer.byteLength(document) > MAX_BYTES) throw new Error('SSH summary too large')
        const precondition = expected === null ? 'missing' : Buffer.from(expected).toString('base64')
        const result = await exec(['write', precondition, document], signal)
        return result === 'saved'
      },
    }
    return connection
  }

  const transport: JsonRpcTransportPeer = {
    async request(method, params, signal) {
      const { id, assetId } = params as { id?: unknown; assetId?: unknown }
      if (typeof id !== 'string' || (method !== 'ui.ssh_connect' && method !== 'ui.ssh_disconnect')) {
        return sidecar.request(method, params, signal)
      }
      connections.delete(id)
      attempts.delete(id)
      if (method === 'ui.ssh_disconnect' || typeof assetId !== 'string' || !assetId) {
        return sidecar.request(method, params, signal)
      }
      const attempt = Symbol()
      attempts.set(id, attempt)
      try {
        const result = await sidecar.request(method, params, signal)
        if (attempts.get(id) === attempt && !signal?.aborted &&
            (result as { connected?: boolean } | null)?.connected === true) {
          const connection = makeConnection(assetId, id)
          connections.set(id, connection)
          for (const listener of listeners) queueMicrotask(() => {
            if (listeners.has(listener) && connections.get(id) === connection) {
              try { listener(connection) } catch { /* optional observer */ }
            }
          })
        }
        return result
      } finally {
        if (attempts.get(id) === attempt) attempts.delete(id)
      }
    },
    notify: (method, params) => sidecar.notify(method, params),
  }
  return { service, transport }
}
