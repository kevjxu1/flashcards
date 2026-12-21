import { useCallback, useId, useState } from 'react'
import type { FormEvent } from 'react'
import type { Card, CardInput, Deck } from '@flashcards/contracts'
import { api } from './api'
import { deckFileName, saveFile } from './deckFile'
import { useAction, useResource } from './hooks'
import { StudySession } from './StudySession'

function CardForm({ card, busy, onSave, onCancel }: {
  card?: Card
  busy: boolean
  onSave: (input: CardInput) => void
  onCancel: () => void
}) {
  const frontId = useId()
  const backId = useId()
  const [front, setFront] = useState(card?.front ?? '')
  const [back, setBack] = useState(card?.back ?? '')
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!busy && front.trim() && back.trim()) onSave({ front, back })
  }
  return (
    <form className="card-form" onSubmit={submit}>
      <h3>{card ? 'Edit card' : 'New card'}</h3>
      <div className="card-fields">
        <div>
          <label htmlFor={frontId}>Front content</label>
          <textarea id={frontId} value={front} onChange={(event) => setFront(event.target.value)}
            rows={4} maxLength={10_000} required disabled={busy} />
        </div>
        <div>
          <label htmlFor={backId}>Back content</label>
          <textarea id={backId} value={back} onChange={(event) => setBack(event.target.value)}
            rows={4} maxLength={10_000} required disabled={busy} />
        </div>
      </div>
      <div className="actions">
        <button disabled={busy || !front.trim() || !back.trim()}>Save card</button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}

export function DeckEditor({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const load = useCallback((signal: AbortSignal) => api.deck(id, signal), [id])
  const deck = useResource(load)
  const action = useAction()
  const [form, setForm] = useState<{ card?: Card }>()
  const [studyDeck, setStudyDeck] = useState<Deck>()

  if (studyDeck) return <StudySession deck={studyDeck} onExit={() => setStudyDeck(undefined)} />
  if (deck.state.status === 'loading') {
    return <section className="panel detail"><p role="status">Loading deck...</p></section>
  }
  if (deck.state.status === 'error') {
    return (
      <section className="panel detail">
        <p role="alert">{deck.state.message}</p>
        <button className="secondary" onClick={deck.retry}>Retry deck</button>
      </section>
    )
  }

  const { name, cards } = deck.state.data
  const editing = form?.card
  return (
    <section className="panel detail" aria-label="Deck editor">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Deck</p>
          <h2>{name}</h2>
          <p className="muted">{cards.length} {cards.length === 1 ? 'card' : 'cards'}</p>
        </div>
        <div className="actions">
          <button disabled={action.busy || !!form}
            onClick={() => void action.run(async () => setStudyDeck(await api.deck(id)))}>
            Study deck
          </button>
          <button className="secondary" disabled={action.busy}
            onClick={() => void action.run(async () => saveFile(await api.exportDeck(id), deckFileName(name)))}>
            Export deck
          </button>
          <button className="danger" disabled={action.busy} onClick={() => {
            if (!window.confirm(`Delete "${name}" and all its cards?`)) return
            void action.run(async () => { await api.deleteDeck(id); onDeleted() })
          }}>Delete deck</button>
        </div>
      </div>
      {action.error && <p className="error" role="alert">{action.error}</p>}
      <div className="section-heading cards-heading">
        <h3>Cards</h3>
        {!form && <button className="secondary" disabled={action.busy} onClick={() => setForm({})}>Add card</button>}
      </div>
      {form && (
        <CardForm key={editing?.id ?? 'new'} card={editing} busy={action.busy} onCancel={() => setForm(undefined)}
          onSave={(input) => void action.run(async () => {
            const card = editing ? await api.updateCard(id, editing.id, input) : await api.createCard(id, input)
            deck.update((current) => ({
              ...current,
              cards: editing ? current.cards.map((entry) => entry.id === editing.id ? card : entry)
                : [...current.cards, card],
            }))
            setForm(undefined)
          })} />
      )}
      {cards.length === 0 && !form && <p className="empty">No cards yet. Add a card to get started.</p>}
      {cards.length > 0 && (
        <ol className="card-list" aria-label="Cards">
          {cards.map((card) => (
            <li key={card.id} className="card-row">
              <div className="card-fields">
                <div><p className="eyebrow">Front</p><p className="card-text">{card.front}</p></div>
                <div><p className="eyebrow">Back</p><p className="card-text">{card.back}</p></div>
              </div>
              <div className="actions">
                <button className="secondary" disabled={action.busy || !!form}
                  onClick={() => setForm({ card })}>Edit card</button>
                <button className="danger" disabled={action.busy || !!form} onClick={() => void action.run(async () => {
                  await api.deleteCard(id, card.id)
                  deck.update((current) => ({ ...current, cards: current.cards.filter((entry) => entry.id !== card.id) }))
                })}>Delete card</button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
