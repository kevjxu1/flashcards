import { useState } from 'react'
import type { Deck } from '@flashcards/contracts'
import { beginStudy, draw, flip, restartPass, shuffleRemaining } from './study'

export function StudySession({ deck, onExit }: { deck: Deck; onExit: () => void }) {
  const [study, setStudy] = useState(() => beginStudy(deck.cards))
  const total = study.order.length
  const remaining = study.remaining.length
  const complete = total > 0 && remaining === 0
  return (
    <section className="panel detail" aria-label="Study session">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Study session</p>
          <h2>{deck.name}</h2>
        </div>
        <button className="secondary" onClick={onExit}>Exit study</button>
      </div>
      <p className="study-progress" aria-live="polite">
        {total > 0 && (complete ? `Pass complete - ${total} of ${total} drawn` : `${total - remaining} of ${total} drawn`)}
      </p>
      <div className={`study-card${study.revealed ? ' revealed' : ''}`} aria-live="polite">
        {study.drawn ? (
          <>
            <p className="eyebrow">{study.revealed ? 'Back' : 'Front'}</p>
            <p className="face">{study.revealed ? study.drawn.back : study.drawn.front}</p>
          </>
        ) : (
          <p>{total === 0 ? 'This deck has no cards to study.' : 'Draw the first card when you are ready.'}</p>
        )}
      </div>
      {total > 0 && (
        <div className="actions study-actions">
          {complete ? (
            <button onClick={() => setStudy(restartPass)}>Restart pass</button>
          ) : (
            <button onClick={() => setStudy(draw)}>Draw card</button>
          )}
          <button className="secondary" disabled={!study.drawn || study.revealed} onClick={() => setStudy(flip)}>
            Flip card
          </button>
          {remaining > 0 && (
            <button className="secondary" disabled={remaining < 2} onClick={() => setStudy(shuffleRemaining)}>
              Shuffle remaining
            </button>
          )}
        </div>
      )}
    </section>
  )
}
