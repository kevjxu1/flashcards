import { expect, test } from 'vitest'
import { beginStudy, draw, flip, restartPass } from '../src/study'

const cards = ['one', 'two', 'three'].map((id) => ({ id, front: `Front ${id}`, back: `Back ${id}` }))

test('draws in saved order without repeats and can flip the final card', () => {
  let state = draw(beginStudy(cards))
  expect(state.drawn?.id).toBe('one')
  expect(state.revealed).toBe(false)
  state = flip(state)
  expect(state.drawn?.id).toBe('one')
  expect(state.revealed).toBe(true)

  state = draw(state)
  expect(state.drawn?.id).toBe('two')
  expect(state.revealed).toBe(false)
  state = draw(state)
  expect(state.drawn?.id).toBe('three')
  expect(state.remaining).toEqual([])
  expect(draw(state)).toBe(state)
  expect(flip(state)).toMatchObject({ revealed: true, drawn: { back: 'Back three' } })
})

test('restarts with the original ordered snapshot and handles an empty deck', () => {
  const saved = cards.map((card) => ({ ...card }))
  const study = draw(beginStudy(saved))
  saved.reverse()
  saved.forEach((card) => { card.front = 'Edited elsewhere' })
  const restarted = restartPass(study)
  expect(restarted.remaining).toEqual(cards)
  expect(restarted.drawn).toBeUndefined()
  expect(restarted.revealed).toBe(false)

  const empty = beginStudy([])
  expect(draw(empty)).toBe(empty)
  expect(flip(empty)).toBe(empty)
})
