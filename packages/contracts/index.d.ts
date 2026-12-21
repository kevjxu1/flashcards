export interface NameInput {
  name: string
}

export interface Group extends NameInput {
  id: string
}

export interface DeckSummary extends NameInput {
  id: string
  groupId: string
}

export interface CardInput {
  front: string
  back: string
}

export interface Card extends CardInput {
  id: string
  createdAt: string
}

export interface Deck extends DeckSummary {
  cards: Card[]
}

// The document written by deck export and read by deck import.
export interface DeckFile extends NameInput {
  format: 'flashcards-deck'
  version: 1
  cards: CardInput[]
}

export type Environment = 'debug' | 'ppe' | 'production'

export interface SessionUser {
  name: string
  email: string
}

export interface SessionInfo {
  environment: Environment
  user: SessionUser | null
}
