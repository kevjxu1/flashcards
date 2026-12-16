import { useCallback, useEffect, useId, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { Group, SessionInfo } from '@flashcards/contracts'
import { api, onSessionExpired } from './api'
import { DeckEditor } from './DeckEditor'
import { useAction, useResource } from './hooks'

function NameForm({ item, onCreate }: { item: 'group' | 'deck'; onCreate: (name: string) => Promise<void> }) {
  const fieldId = useId()
  const [name, setName] = useState('')
  const action = useAction()
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim() || action.busy) return
    if (await action.run(() => onCreate(name))) setName('')
  }
  return (
    <form className="name-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor={fieldId}>{item === 'group' ? 'Group name' : 'Deck name'}</label>
      <input id={fieldId} value={name} onChange={(event) => setName(event.target.value)}
        maxLength={120} required disabled={action.busy} />
      <button disabled={action.busy || !name.trim()}>Create {item}</button>
      {action.error && <p className="error" role="alert">{action.error}</p>}
    </form>
  )
}

const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id)

function SelectionList<T extends Group>({ items, selected, label, onSelect }: {
  items: readonly T[]
  selected?: string
  label: string
  onSelect: (id: string) => void
}) {
  return (
    <ul className="selection-list" aria-label={label}>
      {[...items].sort(byName).map((item) => (
        <li key={item.id}>
          <button className="select-item" aria-pressed={selected === item.id} onClick={() => onSelect(item.id)}>
            {item.name}
          </button>
        </li>
      ))}
    </ul>
  )
}

function Rail({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section className="panel rail" aria-label={name}>
      <h2>{name}</h2>
      {children}
    </section>
  )
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <><p className="error" role="alert">{message}</p><button className="secondary" onClick={onRetry}>Retry</button></>
}

function GroupWorkspace({ group }: { group: Group }) {
  const load = useCallback((signal: AbortSignal) => api.decks(group.id, signal), [group.id])
  const decks = useResource(load)
  const [deckId, setDeckId] = useState<string>()
  const state = decks.state
  return (
    <>
      <Rail name="Decks">
        <p className="rail-context">{group.name}</p>
        {state.status === 'loading' && <p role="status">Loading decks...</p>}
        {state.status === 'error' && <LoadError message={state.message} onRetry={decks.retry} />}
        {state.status === 'ready' && (
          <>
            {state.data.length ? (
              <SelectionList items={state.data} selected={deckId} label="Decks" onSelect={setDeckId} />
            ) : <p className="muted">No decks in this group yet.</p>}
            <NameForm item="deck" onCreate={async (name) => {
              const created = await api.createDeck(group.id, name)
              decks.update((current) => [...current, created])
              setDeckId(created.id)
            }} />
          </>
        )}
      </Rail>
      {deckId ? (
        <DeckEditor key={deckId} id={deckId} onDeleted={() => {
          decks.update((current) => current.filter((item) => item.id !== deckId))
          setDeckId((current) => current === deckId ? undefined : current)
        }} />
      ) : (
        <section className="panel detail empty-detail">
          <h2>Open a deck</h2>
          <p>Select a deck to see its cards, or create one in this group.</p>
        </section>
      )}
    </>
  )
}

const environmentBadge = { debug: 'Local demo', ppe: 'PPE', production: undefined } as const

function Masthead({ session, onSignOut }: { session: SessionInfo; onSignOut?: () => void }) {
  const badge = environmentBadge[session.environment]
  return (
    <header className="masthead">
      <div className="brand"><span className="brand-mark" aria-hidden="true" /><h1>Flashcards</h1></div>
      <div className="masthead-actions">
        {badge && <span className="demo-badge">{badge}</span>}
        {onSignOut && session.user && (
          <>
            <span className="muted account">{session.user.email}</span>
            <button className="secondary" onClick={onSignOut}>Sign out</button>
          </>
        )}
      </div>
    </header>
  )
}

const signInFailed = 'Sign-in did not complete. Please try again.'
const signInMessages: Record<string, string> = {
  sign_in_failed: signInFailed,
  not_allowed: "This Google account isn't allowed in this environment.",
  email_not_verified: 'The email address on this Google account is not verified.',
}

function SignIn({ session }: { session: SessionInfo }) {
  const [problem] = useState(() => {
    const code = new URLSearchParams(window.location.search).get('error')
    return code ? signInMessages[code] ?? signInFailed : undefined
  })
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname)
  }, [])
  const returnTo = encodeURIComponent(window.location.pathname)
  return (
    <>
      <Masthead session={session} />
      <main className="workspace">
        <section className="panel empty-detail sign-in" aria-label="Sign in">
          <p className="eyebrow">Welcome</p>
          <h2>Sign in to your flashcards</h2>
          <p>Use your Google account to keep your decks safe and available wherever you study.</p>
          {problem && <p className="error" role="alert">{problem}</p>}
          <a className="button-link" href={`/api/auth/google/login?returnTo=${returnTo}`}>Sign in with Google</a>
        </section>
      </main>
    </>
  )
}

function Library({ session, onSignOut }: { session: SessionInfo; onSignOut: () => void }) {
  const groups = useResource(api.groups)
  const [groupId, setGroupId] = useState<string>()
  const state = groups.state
  const group = state.status === 'ready' ? state.data.find((item) => item.id === groupId) : undefined

  return (
    <>
      <Masthead session={session} onSignOut={session.environment === 'debug' ? undefined : onSignOut} />
      <main className="workspace">
        <Rail name="Deck groups">
          {state.status === 'loading' && <p role="status">Loading groups...</p>}
          {state.status === 'error' && <LoadError message={state.message} onRetry={groups.retry} />}
          {state.status === 'ready' && (
            <>
              {state.data.length ? (
                <SelectionList items={state.data} selected={groupId} label="Deck groups" onSelect={setGroupId} />
              ) : <p className="muted">No groups yet.</p>}
              <NameForm item="group" onCreate={async (name) => {
                const created = await api.createGroup(name)
                groups.update((current) => [...current, created])
                setGroupId(created.id)
              }} />
            </>
          )}
        </Rail>
        {group ? <GroupWorkspace key={group.id} group={group} /> : (
          <section className="panel empty-detail welcome">
            <p className="eyebrow">Your library</p>
            <h2>Make something worth remembering.</h2>
            <p>Create or select a deck group to organize your flashcards by topic.</p>
          </section>
        )}
      </main>
    </>
  )
}

export function App() {
  const session = useResource(api.session)
  // Subscribed on every render so it always calls the latest retry.
  useEffect(() => onSessionExpired(session.retry))
  const state = session.state

  if (state.status === 'loading') return <p className="page-status" role="status">Loading...</p>
  if (state.status === 'error') {
    return <div className="page-status"><LoadError message={state.message} onRetry={session.retry} /></div>
  }
  if (!state.data.user) return <SignIn session={state.data} />
  return (
    <Library
      session={state.data}
      onSignOut={() => { void api.signOut().catch(() => undefined).then(session.retry) }}
    />
  )
}
