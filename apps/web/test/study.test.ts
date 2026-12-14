import { expect, test } from 'vitest'
import { beginStudy, draw, flip, restartPass, shuffleRemaining } from '../src/study'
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
  expect(first.revealed).toBe(false)
  expect(flip(first).revealed).toBe(true)
  expect(draw(flip(first)).revealed).toBe(false)

  const { state, drawnIds } = drawAll(start)
  expect(drawnIds).toEqual(['a', 'b', 'c', 'd'])
  expect(draw(state)).toBe(state)
  expect(flip(state)).toMatchObject({ revealed: true, drawn: { id: 'd', back: 'Back d' } })
})

test('shuffles only the cards not yet drawn and leaves the drawn card as is', () => {
  const flipped = flip(draw(beginStudy(unordered)))
  const shuffled = shuffleRemaining(flipped, firstPick)
  expect(ids(shuffled.remaining)).toEqual(['c', 'd', 'b'])
  expect(ids(shuffled.order)).toEqual(['a', 'c', 'd', 'b'])
  expect(shuffled.drawn?.id).toBe('a')
  expect(shuffled.revealed).toBe(true)
  expect(drawAll(shuffled).drawnIds).toEqual(['c', 'd', 'b'])
})

test('restarts in the previous order, including a mid-pass shuffle', () => {
  const plain = restartPass(drawAll(beginStudy(unordered)).state)
  expect(ids(plain.remaining)).toEqual(['a', 'b', 'c', 'd'])
  expect(plain.drawn).toBeUndefined()
  expect(plain.revealed).toBe(false)

  const shuffledPass = drawAll(shuffleRemaining(draw(beginStudy(unordered)), firstPick)).state
  expect(ids(restartPass(shuffledPass).remaining)).toEqual(['a', 'c', 'd', 'b'])
})

test('handles an empty deck', () => {
  const empty = beginStudy([])
  expect(draw(empty)).toBe(empty)
  expect(flip(empty)).toBe(empty)
})
