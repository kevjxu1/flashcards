import { useEffect, useState } from 'react'

type LoadState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T }

const messageFor = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.'

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ status: 'ready', data }) },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', message: messageFor(error) })
      },
    )
    return () => controller.abort()
  }, [load, attempt])

  return {
    state,
    retry() {
      setState({ status: 'loading' })
      setAttempt((current) => current + 1)
    },
    update(change: (data: T) => T) {
      setState((current) => current.status === 'ready' ? { status: 'ready', data: change(current.data) } : current)
    },
  }
}

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  return {
    busy,
    error,
    async run(action: () => Promise<void>) {
      setBusy(true)
      setError(undefined)
      try {
        await action()
        return true
      } catch (error) {
        setError(messageFor(error))
        return false
      } finally {
        setBusy(false)
      }
    },
  }
}
