import type { Deck, DeckSummary, Group } from '@flashcards/contracts'
import { expect, test } from '@playwright/test'

test('manages a deck and studies a browser-only snapshot', async ({ page, request }) => {
  const groupName = 'Vietnamese'
  const deckName = 'Greetings'
  const first = { front: 'Xin ch\u00e0o', back: 'Hello\nA greeting' }
  const second = { front: 'C\u1ea3m \u01a1n', back: 'Thank you' }
  const third = { front: 'T\u1ea1m bi\u1ec7t', back: 'Goodbye' }
  const editor = page.getByRole('region', { name: 'Deck editor' })
  const study = page.getByRole('region', { name: 'Study session' })
  const cardRow = (front: string) => editor.getByRole('listitem').filter({ hasText: front })
  const group = page.getByRole('button', { name: groupName, exact: true })
  const deck = page.getByRole('button', { name: deckName, exact: true })
  const openStudy = editor.getByRole('button', { name: 'Study deck' })
  const draw = study.getByRole('button', { name: 'Draw card' })
  const flip = study.getByRole('button', { name: 'Flip card' })
  const back = study.locator('.face')
  const browserErrors: string[] = []
  page.on('pageerror', (error) => browserErrors.push(error.message))

  await test.step('create a group and deck, then edit and delete cards', async () => {
    await page.goto('/')
    await expect(page.getByText('Local demo')).toBeVisible()
    await page.getByLabel('Group name').fill(groupName)
    await page.getByRole('button', { name: 'Create group' }).click()
    await page.getByLabel('Deck name').fill(deckName)
    await page.getByRole('button', { name: 'Create deck' }).click()
    await expect(editor.getByRole('heading', { name: deckName })).toBeVisible()

    await openStudy.click()
    await expect(study.getByText('This deck has no cards to study.')).toBeVisible()
    await expect(draw).toHaveCount(0)
    await study.getByRole('button', { name: 'Exit study' }).click()

    for (const card of [first, second, third, { front: 'Remove this card', back: 'Temporary' }]) {
      await editor.getByRole('button', { name: 'Add card' }).click()
      await editor.getByLabel('Front content').fill(card.front)
      await editor.getByLabel('Back content').fill(card.back)
      await editor.getByRole('button', { name: 'Save card' }).click()
      await expect(cardRow(card.front)).toBeVisible()
    }
    await cardRow(second.front).getByRole('button', { name: 'Edit card' }).click()
    await editor.getByLabel('Back content').fill('Thanks')
    await editor.getByRole('button', { name: 'Save card' }).click()
    await expect(cardRow(second.front)).toContainText('Thanks')
    await cardRow('Remove this card').getByRole('button', { name: 'Delete card' }).click()
    await expect(editor.getByRole('listitem')).toHaveCount(3)
  })

  const groups: Group[] = await (await request.get('/api/groups')).json()
  const groupId = groups.find((item) => item.name === groupName)?.id
  expect(groupId).toBeTruthy()
  const decks: DeckSummary[] = await (await request.get(`/api/groups/${groupId}/decks`)).json()
  const deckId = decks.find((item) => item.name === deckName)?.id
  expect(deckId).toBeTruthy()
  const deckUrl = `/api/decks/${deckId}`
  const saved: Deck = await (await request.get(deckUrl)).json()
  const savedFirst = saved.cards[0]!
  const newBack = 'Hello from another window'

  await test.step('draw in order, flip, and restart without touching the API', async () => {
    await openStudy.click()
    await expect(draw).toBeVisible()
    await expect(study.getByRole('button', { name: /shuffle/i })).toHaveCount(0)
    const apiRequests: string[] = []
    const recordApi = (event: { url(): string }) => {
      if (new URL(event.url()).pathname.startsWith('/api/')) apiRequests.push(event.url())
    }
    page.on('request', recordApi)
    try {
      await draw.click()
      await expect(back).toHaveText(first.front)
      await expect(study.getByText('A greeting', { exact: false })).toHaveCount(0)
      const update = await request.put(`${deckUrl}/cards/${savedFirst.id}`, {
        data: { front: first.front, back: newBack },
      })
      expect(update.ok()).toBeTruthy()
      await flip.click()
      await expect(back).toHaveText('Hello A greeting')

      for (const card of [{ ...second, back: 'Thanks' }, third]) {
        await draw.click()
        await expect(back).toHaveText(card.front)
        await flip.click()
        await expect(back).toHaveText(card.back)
      }
      await expect(study.getByText('Pass complete', { exact: false })).toBeVisible()
      await study.getByRole('button', { name: 'Restart pass' }).click()
      await draw.click()
      await flip.click()
      await expect(back).toHaveText('Hello A greeting')
      expect(apiRequests).toEqual([])
    } finally {
      page.off('request', recordApi)
    }
  })

  await test.step('load saved edits in a new session and confirm deck deletion', async () => {
    await study.getByRole('button', { name: 'Exit study' }).click()
    await openStudy.click()
    await draw.click()
    await flip.click()
    await expect(back).toHaveText(newBack)
    await page.reload()
    await expect(study).toHaveCount(0)
    await group.click()
    await deck.click()
    await expect(cardRow(first.front)).toContainText(newBack)
    await expect(editor.getByRole('listitem')).toHaveCount(3)

    const remove = editor.getByRole('button', { name: 'Delete deck' })
    page.once('dialog', (dialog) => dialog.dismiss())
    await remove.click()
    await expect(editor).toBeVisible()
    page.once('dialog', (dialog) => dialog.accept())
    await remove.click()
    await expect(page.getByText('No decks in this group yet.')).toBeVisible()
    expect((await request.get(deckUrl)).status()).toBe(404)
    expect(browserErrors).toEqual([])
  })
})
