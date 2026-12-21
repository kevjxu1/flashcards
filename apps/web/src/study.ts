import type { Card } from '@flashcards/contracts'

export type Face = 'front' | 'back'

export interface StudyState {
  order: readonly Card[]
  remaining: readonly Card[]
  drawn: Card | undefined
  // The side of the drawn card that is showing.
  face: Face
  // The side a newly drawn card shows first.
  startFace: Face
  // Position in `order` from which the cards were last shuffled together, if they ever were.
  shuffledFrom: number | undefined
}

function startPass(order: readonly Card[], previous?: StudyState): StudyState {
  return {
    order,
    remaining: order,
    drawn: undefined,
    face: 'front',
    startFace: previous?.startFace ?? 'front',
    shuffledFrom: previous?.shuffledFrom,
  }
}

const drawnCount = (state: StudyState) => state.order.length - state.remaining.length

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

// Replays the pass as it was played, including any mid-pass shuffle. The show-back-first choice carries over.
export function restartPass(state: StudyState) {
  return startPass(state.order, state)
}

export function setStartFace(state: StudyState, startFace: Face): StudyState {
  return state.startFace === startFace ? state : { ...state, startFace }
}

// True when every card still to be drawn already sits in a stretch of the order that was shuffled together.
export function remainingShuffled(state: StudyState) {
  return state.shuffledFrom !== undefined && drawnCount(state) >= state.shuffledFrom
}

// Shuffles only the cards not yet drawn; drawn cards stay first in the pass order. Does nothing when fewer than
// two cards remain or the remaining cards are already shuffled.
export function shuffleRemaining(state: StudyState, random: () => number = Math.random): StudyState {
  if (state.remaining.length < 2 || remainingShuffled(state)) return state
  const drawn = drawnCount(state)
  const remaining = shuffle(state.remaining, random)
  return { ...state, order: [...state.order.slice(0, drawn), ...remaining], remaining, shuffledFrom: drawn }
}

export function draw(state: StudyState): StudyState {
  const [drawn, ...remaining] = state.remaining
  return drawn ? { ...state, drawn, remaining, face: state.startFace } : state
}

// Turns the drawn card over, as many times as wanted.
export function flip(state: StudyState): StudyState {
  return state.drawn ? { ...state, face: state.face === 'front' ? 'back' : 'front' } : state
}
