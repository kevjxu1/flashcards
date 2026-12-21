import type { Card, CardInput, Deck, DeckSummary, Group, SessionInfo } from '@flashcards/contracts'

const expiredListeners = new Set<() => void>()

// Lets the app return to the sign-in screen when any request finds the session gone.
export function onSessionExpired(listener: () => void) {
  expiredListeners.add(listener)
  return () => { expiredListeners.delete(listener) }
}

async function send(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(`/api${path}`, options)
  if (response.status === 401) {
    expiredListeners.forEach((listener) => listener())
    throw new Error('Your session has expired. Sign in again.')
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const message = body && typeof body === 'object' && 'error' in body ? body.error : undefined
    throw new Error(typeof message === 'string' ? message : 'The server could not complete the request.')
  }
  return response
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await send(path, options)
  return response.status === 204 ? undefined as T : response.json()
}

const json = (method: 'POST' | 'PUT', body: object) => ({
  method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
})

export const api = {
  session: (signal: AbortSignal) => request<SessionInfo>('/auth/me', { signal }),
  signOut: () => request<void>('/auth/logout', { method: 'POST' }),
  groups: (signal: AbortSignal) => request<Group[]>('/groups', { signal }),
  createGroup: (name: string) => request<Group>('/groups', json('POST', { name })),
  decks: (groupId: string, signal: AbortSignal) => request<DeckSummary[]>(`/groups/${groupId}/decks`, { signal }),
  createDeck: (groupId: string, name: string) =>
    request<DeckSummary>(`/groups/${groupId}/decks`, json('POST', { name })),
  importDeck: (groupId: string, file: object) =>
    request<DeckSummary>(`/groups/${groupId}/import`, json('POST', file)),
  deck: (id: string, signal?: AbortSignal) => request<Deck>(`/decks/${id}`, { signal }),
  exportDeck: async (id: string) => (await send(`/decks/${id}/export`)).blob(),
  deleteDeck: (id: string) => request<void>(`/decks/${id}`, { method: 'DELETE' }),
  createCard: (deckId: string, card: CardInput) => request<Card>(`/decks/${deckId}/cards`, json('POST', card)),
  updateCard: (deckId: string, id: string, card: CardInput) =>
    request<Card>(`/decks/${deckId}/cards/${id}`, json('PUT', card)),
  deleteCard: (deckId: string, id: string) => request<void>(`/decks/${deckId}/cards/${id}`, { method: 'DELETE' }),
}
