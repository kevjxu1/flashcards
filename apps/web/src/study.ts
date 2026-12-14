import type { Card } from '@flashcards/contracts'

export interface StudyState {
  snapshot: readonly Card[]
  remaining: readonly Card[]
  drawn: Card | undefined
  revealed: boolean
}

function startPass(snapshot: readonly Card[]): StudyState {
  return { snapshot, remaining: snapshot, drawn: undefined, revealed: false }
}

export function beginStudy(cards: readonly Card[]) {
  return startPass(cards.map((card) => ({ ...card })))
}

export function restartPass(state: StudyState) {
  return startPass(state.snapshot)
}

export function draw(state: StudyState): StudyState {
  const [drawn, ...remaining] = state.remaining
  return drawn ? { ...state, drawn, remaining, revealed: false } : state
}

export function flip(state: StudyState): StudyState {
  return state.drawn && !state.revealed ? { ...state, revealed: true } : state
}
