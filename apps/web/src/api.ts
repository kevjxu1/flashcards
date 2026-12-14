import type { Card, CardInput, Deck, DeckSummary, Group } from '@flashcards/contracts'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, options)
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const message = body && typeof body === 'object' && 'error' in body ? body.error : undefined
    throw new Error(typeof message === 'string' ? message : 'The server could not complete the request.')
  }
  return response.status === 204 ? undefined as T : response.json()
}

const json = (method: 'POST' | 'PUT', body: object) => ({
  method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
})

export const api = {
  groups: (signal: AbortSignal) => request<Group[]>('/groups', { signal }),
  createGroup: (name: string) => request<Group>('/groups', json('POST', { name })),
  decks: (groupId: string, signal: AbortSignal) => request<DeckSummary[]>(`/groups/${groupId}/decks`, { signal }),
  createDeck: (groupId: string, name: string) =>
    request<DeckSummary>(`/groups/${groupId}/decks`, json('POST', { name })),
  deck: (id: string, signal?: AbortSignal) => request<Deck>(`/decks/${id}`, { signal }),
  deleteDeck: (id: string) => request<void>(`/decks/${id}`, { method: 'DELETE' }),
  createCard: (deckId: string, card: CardInput) => request<Card>(`/decks/${deckId}/cards`, json('POST', card)),
  updateCard: (deckId: string, id: string, card: CardInput) =>
    request<Card>(`/decks/${deckId}/cards/${id}`, json('PUT', card)),
  deleteCard: (deckId: string, id: string) => request<void>(`/decks/${deckId}/cards/${id}`, { method: 'DELETE' }),
}
