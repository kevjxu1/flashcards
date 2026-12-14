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
