import { readFile, writeFile } from 'node:fs/promises'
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
  const backFirst = study.getByRole('checkbox', { name: 'Show back first' })
  const shuffle = study.getByRole('button', { name: 'Shuffle remaining' })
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
  expect(saved.cards.map((card) => card.front)).toEqual([first.front, second.front, third.front])
  const savedFirst = saved.cards[0]!
  const newBack = 'Hello from another window'
  const expectedBacks = new Map([[first.front, 'Hello A greeting'], [second.front, 'Thanks'], [third.front, third.back]])
  const fronts = new Set(expectedBacks.keys())

  // Draws and flips cards, returning their fronts in the order shown.
  async function studyPass(backs: Map<string, string>, count = backs.size) {
    const seen: string[] = []
    for (let index = 0; index < count; index++) {
      await draw.click()
      await expect(study.getByText('Front', { exact: true })).toBeVisible()
      const front = await back.innerText()
      seen.push(front)
      await flip.click()
      await expect(back).toHaveText(backs.get(front) ?? 'unexpected card')
    }
    return seen
  }

  await test.step('study in creation order, shuffle the undrawn cards, and restart without touching the API', async () => {
    await openStudy.click()
    await expect(draw).toBeVisible()
    await expect(shuffle).toBeEnabled()
    await expect(backFirst).not.toBeChecked()
    const apiRequests: string[] = []
    const recordApi = (event: { url(): string }) => {
      if (new URL(event.url()).pathname.startsWith('/api/')) apiRequests.push(event.url())
    }
    page.on('request', recordApi)
    try {
      const update = await request.put(`${deckUrl}/cards/${savedFirst.id}`, {
        data: { front: first.front, back: newBack },
      })
      expect(update.ok()).toBeTruthy()

      const played = await studyPass(expectedBacks, 1)
      expect(played).toEqual([first.front])

      // A card can be turned over any number of times.
      await expect(flip).toBeEnabled()
      await flip.click()
      await expect(study.getByText('Front', { exact: true })).toBeVisible()
      await expect(back).toHaveText(first.front)
      await flip.click()
      await expect(study.getByText('Back', { exact: true })).toBeVisible()
      await expect(back).toHaveText('Hello A greeting')
      await expect(flip).toBeEnabled()

      // Shuffling the undrawn cards once leaves nothing more to shuffle, and says so.
      await expect(shuffle).toBeEnabled()
      await shuffle.click()
      await expect(back).toHaveText('Hello A greeting')
      await expect(shuffle).toBeDisabled()
      await expect(study.getByText('Remaining cards are already shuffled')).toBeVisible()
      played.push(...await studyPass(expectedBacks, 2))
      expect(new Set(played)).toEqual(fronts)
      await expect(study.getByText('Pass complete', { exact: false })).toBeVisible()
      await expect(draw).toHaveCount(0)
      await expect(shuffle).toHaveCount(0)

      await study.getByRole('button', { name: 'Restart pass' }).click()
      expect(await studyPass(expectedBacks)).toEqual(played)

      // Restarting always turns shuffling back on for the new pass.
      await study.getByRole('button', { name: 'Restart pass' }).click()
      await expect(shuffle).toBeEnabled()

      // Shuffle before drawing anything, play the whole pass, and restart: shuffling is available again.
      await shuffle.click()
      await expect(shuffle).toBeDisabled()
      await expect(study.getByText('Remaining cards are already shuffled')).toBeVisible()
      const reshuffled = await studyPass(expectedBacks)
      expect(new Set(reshuffled)).toEqual(fronts)
      await expect(study.getByText('Pass complete', { exact: false })).toBeVisible()
      await study.getByRole('button', { name: 'Restart pass' }).click()
      await expect(shuffle).toBeEnabled()

      // Show back first applies to the cards drawn after the box is ticked, never to the card on screen.
      await backFirst.check()
      await draw.click()
      await expect(study.getByText('Back', { exact: true })).toBeVisible()
      await expect(back).toHaveText(expectedBacks.get(reshuffled[0] ?? '') ?? 'unexpected card')
      await backFirst.uncheck()
      await expect(study.getByText('Back', { exact: true })).toBeVisible()
      await expect(back).toHaveText(expectedBacks.get(reshuffled[0] ?? '') ?? 'unexpected card')
      await flip.click()
      await expect(study.getByText('Front', { exact: true })).toBeVisible()
      await expect(back).toHaveText(reshuffled[0] ?? '')
      await draw.click()
      await expect(study.getByText('Front', { exact: true })).toBeVisible()
      await expect(back).toHaveText(reshuffled[1] ?? '')
      await backFirst.check()
      expect(apiRequests).toEqual([])
    } finally {
      page.off('request', recordApi)
    }
  })

  await test.step('load saved edits in a new session and confirm deck deletion', async () => {
    await study.getByRole('button', { name: 'Exit study' }).click()
    await openStudy.click()
    // A new session starts front-first, even though the last one ended with the box ticked.
    await expect(backFirst).not.toBeChecked()
    const order = await studyPass(new Map([...expectedBacks, [first.front, newBack]]))
    expect(order).toEqual([first.front, second.front, third.front])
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

test('exports a deck to a file, imports it back with the same text, and rejects bad files', async ({ page, request }, testInfo) => {
  const groupName = 'Import and export'
  const deckName = 'Phrases'
  const cards = [
    { front: 'Xin ch\u00e0o', back: 'Hello\nA greeting' },
    { front: '\u4f60\u597d', back: '\ud83d\udc4b' },
    { front: 'Third', back: 'Back of third' },
  ]
  const editor = page.getByRole('region', { name: 'Deck editor' })
  const deckButtons = page.getByRole('button', { name: deckName, exact: true })
  const importField = page.getByLabel('Import a deck from a file')
  const browserErrors: string[] = []
  page.on('pageerror', (error) => browserErrors.push(error.message))

  await page.goto('/')
  await page.getByLabel('Group name').fill(groupName)
  await page.getByRole('button', { name: 'Create group' }).click()
  await page.getByLabel('Deck name').fill(deckName)
  await page.getByRole('button', { name: 'Create deck' }).click()
  await expect(editor.getByRole('heading', { name: deckName })).toBeVisible()
  for (const card of cards) {
    await editor.getByRole('button', { name: 'Add card' }).click()
    await editor.getByLabel('Front content').fill(card.front)
    await editor.getByLabel('Back content').fill(card.back)
    await editor.getByRole('button', { name: 'Save card' }).click()
    await expect(editor.getByRole('listitem').filter({ hasText: card.front })).toBeVisible()
  }

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    editor.getByRole('button', { name: 'Export deck' }).click(),
  ])
  expect(download.suggestedFilename()).toBe(`${deckName}.flashcards.json`)
  const filePath = testInfo.outputPath('phrases.flashcards.json')
  await download.saveAs(filePath)
  expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({ format: 'flashcards-deck', version: 1, name: deckName, cards })

  await importField.setInputFiles(filePath)
  await expect(page.getByText(`Imported "${deckName}".`)).toBeVisible()
  await expect(deckButtons).toHaveCount(2)
  await expect(editor.getByRole('listitem')).toHaveCount(3)

  const groups: Group[] = await (await request.get('/api/groups')).json()
  const groupId = groups.find((item) => item.name === groupName)?.id
  const listUrl = `/api/groups/${groupId}/decks`
  const decks: DeckSummary[] = await (await request.get(listUrl)).json()
  expect(decks.map((deck) => deck.name)).toEqual([deckName, deckName])
  for (const { id } of decks) {
    const saved: Deck = await (await request.get(`/api/decks/${id}`)).json()
    expect(saved.cards.map(({ front, back }) => ({ front, back }))).toEqual(cards)
  }

  const broken = testInfo.outputPath('broken.flashcards.json')
  await writeFile(broken, JSON.stringify({ format: 'flashcards-deck', version: 1, name: 'Broken', cards: [cards[0], { front: '', back: 'x' }] }))
  await importField.setInputFiles(broken)
  await expect(page.getByRole('alert')).toHaveText('Card 2: the front is empty.')
  const notJson = testInfo.outputPath('notes.json')
  await writeFile(notJson, 'not json at all')
  await importField.setInputFiles(notJson)
  await expect(page.getByRole('alert')).toHaveText('That file is not valid JSON.')
  await expect(page.getByRole('button', { name: 'Broken', exact: true })).toHaveCount(0)
  expect(await (await request.get(listUrl)).json()).toHaveLength(2)

  // Text over the limit is refused with a reason, and stays in the form so it can be shortened.
  await editor.getByRole('button', { name: 'Add card' }).click()
  await editor.getByLabel('Front content').fill('x'.repeat(501))
  await editor.getByLabel('Back content').fill('Too long')
  await editor.getByRole('button', { name: 'Save card' }).click()
  await expect(editor.getByRole('alert')).toHaveText('The front is too long (the limit is 500 characters).')
  await expect(editor.getByLabel('Front content')).toHaveValue('x'.repeat(501))
  await editor.getByLabel('Front content').fill('x'.repeat(500))
  await editor.getByRole('button', { name: 'Save card' }).click()
  await expect(editor.getByRole('listitem')).toHaveCount(4)
  expect(browserErrors).toEqual([])
})
