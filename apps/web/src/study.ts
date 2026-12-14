import type { Card } from '@flashcards/contracts'

export interface StudyState {
  order: readonly Card[]
  remaining: readonly Card[]
  drawn: Card | undefined
  revealed: boolean
}

function startPass(order: readonly Card[]): StudyState {
  return { order, remaining: order, drawn: undefined, revealed: false }
}

function shuffle(cards: readonly Card[], random: () => number) {
  const shuffled = [...cards]
  for (let index = shuffled.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    const card = shuffled[index]
    const swap = shuffled[other]
    if (card && swap) {
      shuffled[index] = swap
      shuffled[other] = card
    }
  }
  return shuffled
}

const byCreation = (a: Card, b: Card) => {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function beginStudy(cards: readonly Card[]) {
  return startPass(cards.map((card) => ({ ...card })).sort(byCreation))
}

// Replays the pass as it was played, including any mid-pass shuffle.
export function restartPass(state: StudyState) {
  return startPass(state.order)
}

// Shuffles only the cards not yet drawn; drawn cards stay first in the pass order.
export function shuffleRemaining(state: StudyState, random: () => number = Math.random): StudyState {
  const drawnCount = state.order.length - state.remaining.length
  const remaining = shuffle(state.remaining, random)
  return { ...state, order: [...state.order.slice(0, drawnCount), ...remaining], remaining }
}

export function draw(state: StudyState): StudyState {
  const [drawn, ...remaining] = state.remaining
  return drawn ? { ...state, drawn, remaining, revealed: false } : state
}

export function flip(state: StudyState): StudyState {
  return state.drawn && !state.revealed ? { ...state, revealed: true } : state
}
