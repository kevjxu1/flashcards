import { expect, test } from 'vitest'
import { beginStudy, draw, flip, remainingShuffled, restartPass, setStartFace, shuffleRemaining } from '../src/study'
import type { StudyState } from '../src/study'

const card = (id: string, second: number) => ({
  id, front: `Front ${id}`, back: `Back ${id}`, createdAt: `2026-01-01T00:00:0${second}.000Z`,
})
// Creation order is a, b, c, d; b and c share a timestamp, so id breaks the tie.
const unordered = [card('d', 2), card('c', 1), card('a', 0), card('b', 1)]
const ids = (list: readonly { id: string }[]) => list.map((item) => item.id)
// With random() = 0, Fisher-Yates turns [b, c, d] into [c, d, b].
const firstPick = () => 0

function drawAll(start: StudyState) {
  const drawnIds: string[] = []
  let state = start
  while (state.remaining.length > 0) {
    state = draw(state)
    drawnIds.push(state.drawn?.id ?? '')
  }
  return { state, drawnIds }
}

test('starts in createdAt then id order, on a copy of the deck', () => {
  const input = unordered.map((item) => ({ ...item }))
  const state = beginStudy(input)
  expect(ids(state.order)).toEqual(['a', 'b', 'c', 'd'])
  expect(ids(state.remaining)).toEqual(['a', 'b', 'c', 'd'])
  expect(ids(input)).toEqual(['d', 'c', 'a', 'b'])

  input.forEach((item) => { item.front = 'Edited elsewhere' })
  expect(state.order[0]?.front).toBe('Front a')
})

test('draws each card once in order and can flip the last card', () => {
  const start = beginStudy(unordered)
  expect(flip(start)).toBe(start)

  const first = draw(start)
  expect(first.face).toBe('front')

  const { state, drawnIds } = drawAll(start)
  expect(drawnIds).toEqual(['a', 'b', 'c', 'd'])
  expect(draw(state)).toBe(state)
  expect(flip(state)).toMatchObject({ face: 'back', drawn: { id: 'd', back: 'Back d' } })
})

test('flips a card back and forth any number of times, and the next card starts on the front', () => {
  let state = draw(beginStudy(unordered))
  const faces: string[] = []
  for (let turn = 0; turn < 5; turn++) {
    state = flip(state)
    faces.push(state.face)
  }
  expect(faces).toEqual(['back', 'front', 'back', 'front', 'back'])
  expect(state.drawn?.id).toBe('a')
  expect(draw(state)).toMatchObject({ face: 'front', drawn: { id: 'b' } })
})

test('can start each card on its back, and the choice only affects cards drawn afterwards', () => {
  const onScreen = draw(beginStudy(unordered))
  const changed = setStartFace(onScreen, 'back')
  expect(changed.face).toBe('front')
  expect(changed.drawn).toBe(onScreen.drawn)

  const next = draw(changed)
  expect(next).toMatchObject({ face: 'back', drawn: { id: 'b' } })
  expect(flip(next).face).toBe('front')
  expect(flip(flip(next)).face).toBe('back')
  expect(draw(setStartFace(next, 'front')).face).toBe('front')
  expect(setStartFace(next, 'back')).toBe(next)
})

test('shuffles only the cards not yet drawn and leaves the drawn card as is', () => {
  const flipped = flip(draw(beginStudy(unordered)))
  const shuffled = shuffleRemaining(flipped, firstPick)
  expect(ids(shuffled.remaining)).toEqual(['c', 'd', 'b'])
  expect(ids(shuffled.order)).toEqual(['a', 'c', 'd', 'b'])
  expect(shuffled.drawn?.id).toBe('a')
  expect(shuffled.face).toBe('back')
  expect(drawAll(shuffled).drawnIds).toEqual(['c', 'd', 'b'])
})

test('refuses to shuffle again while the remaining cards are already shuffled', () => {
  const start = beginStudy(unordered)
  expect(remainingShuffled(start)).toBe(false)
  const shuffled = shuffleRemaining(start, firstPick)
  expect(ids(shuffled.order)).toEqual(['b', 'c', 'd', 'a'])
  expect(remainingShuffled(shuffled)).toBe(true)
  expect(shuffleRemaining(shuffled, () => 0.99)).toBe(shuffled)

  const drawnSome = draw(draw(shuffled))
  expect(remainingShuffled(drawnSome)).toBe(true)
  expect(shuffleRemaining(drawnSome, () => 0.99)).toBe(drawnSome)
})

test('does not shuffle fewer than two remaining cards', () => {
  const oneLeft = draw(draw(draw(beginStudy(unordered))))
  expect(oneLeft.remaining).toHaveLength(1)
  expect(shuffleRemaining(oneLeft, firstPick)).toBe(oneLeft)
  expect(remainingShuffled(oneLeft)).toBe(false)
})

test('restarts in the previous order, including a mid-pass shuffle', () => {
  const plain = restartPass(drawAll(beginStudy(unordered)).state)
  expect(ids(plain.remaining)).toEqual(['a', 'b', 'c', 'd'])
  expect(plain.drawn).toBeUndefined()
  expect(plain.face).toBe('front')

  const shuffledPass = drawAll(shuffleRemaining(draw(beginStudy(unordered)), firstPick)).state
  expect(ids(restartPass(shuffledPass).remaining)).toEqual(['a', 'c', 'd', 'b'])
})

test('restarting turns the shuffle back on, even when the whole pass was shuffled before any draw', () => {
  const shuffledAtStart = shuffleRemaining(beginStudy(unordered), firstPick)
  const finished = drawAll(shuffledAtStart).state
  expect(remainingShuffled(finished)).toBe(true)

  const restarted = restartPass(finished)
  expect(ids(restarted.remaining)).toEqual(['b', 'c', 'd', 'a'])
  expect(remainingShuffled(restarted)).toBe(false)

  const reshuffled = shuffleRemaining(restarted, firstPick)
  expect(ids(reshuffled.order)).toEqual(['c', 'd', 'a', 'b'])
  expect(remainingShuffled(reshuffled)).toBe(true)
})

test('restarting turns the shuffle back on after a mid-pass shuffle too', () => {
  const midPass = shuffleRemaining(draw(draw(beginStudy(unordered))), firstPick)
  expect(ids(midPass.order)).toEqual(['a', 'b', 'd', 'c'])
  const replay = restartPass(drawAll(midPass).state)
  expect(ids(replay.remaining)).toEqual(['a', 'b', 'd', 'c'])
  expect(remainingShuffled(replay)).toBe(false)
})

test('within a pass drawing alone never disables the shuffle, which can then be used once until the next restart', () => {
  const replay = restartPass(drawAll(shuffleRemaining(beginStudy(unordered), firstPick)).state)
  const drawnTwo = draw(draw(replay))
  expect(remainingShuffled(drawnTwo)).toBe(false)

  const shuffledAgain = shuffleRemaining(drawnTwo, firstPick)
  expect(shuffledAgain).not.toBe(drawnTwo)
  expect(remainingShuffled(shuffledAgain)).toBe(true)
  expect(shuffleRemaining(shuffledAgain, () => 0.99)).toBe(shuffledAgain)

  expect(remainingShuffled(restartPass(drawAll(shuffledAgain).state))).toBe(false)
})

test('restarting keeps the show-back-first choice', () => {
  const backFirst = setStartFace(drawAll(beginStudy(unordered)).state, 'back')
  const restarted = restartPass(backFirst)
  expect(restarted.startFace).toBe('back')
  expect(draw(restarted).face).toBe('back')
})

test('handles an empty deck', () => {
  const empty = beginStudy([])
  expect(draw(empty)).toBe(empty)
  expect(flip(empty)).toBe(empty)
  expect(shuffleRemaining(empty)).toBe(empty)
  expect(remainingShuffled(empty)).toBe(false)
})
