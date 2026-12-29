import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { listBookContributors, type ContributorCard } from '../../services/profileService'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { Avatar } from './Avatar'
import '../../pages/profile.css'

const VISIBLE = 8

/** «Quem já trabalhou neste livro»: só o cartão público de cada pessoa. */
export function BookContributors({ documentId }: { documentId: string }) {
  const [cards, setCards] = useState<ContributorCard[]>()
  const [error, setError] = useState(false)
  const [open, setOpen] = useState<ContributorCard>()
  const [all, setAll] = useState(false)

  useEffect(() => {
    let alive = true
    setCards(undefined); setError(false)
    listBookContributors(documentId).then(rows => { if (alive) setCards(rows) }).catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [documentId])

  if (error) return null
  const shown = all ? cards ?? [] : (cards ?? []).slice(0, VISIBLE)
  return <section className="book-contributors" aria-labelledby="book-contributors-title">
    <div>
      <h2 id="book-contributors-title">Quem já trabalhou neste livro</h2>
      <p>{!cards ? 'Carregando…' : cards.length
        ? `${cards.length} ${cards.length === 1 ? 'pessoa já salvou' : 'pessoas já salvaram'} trabalho aqui. Clique para ver o perfil.`
        : 'Ninguém salvou trabalho neste livro ainda. Você pode ser a primeira pessoa!'}</p>
    </div>
    {cards && cards.length > 0 && <ul className="contributor-list">
      {shown.map(card => <li key={card.userId}>
        <button type="button" className="contributor-chip" onClick={() => setOpen(card)} aria-haspopup="dialog">
          <Avatar name={card.displayName} url={card.avatarUrl} size="small" />
          <span>{card.isYou ? 'Você' : card.displayName}</span>
          {card.contributions != null && <small>{card.contributions}</small>}
        </button>
      </li>)}
      {!all && cards.length > VISIBLE && <li><button type="button" className="btn quiet small" onClick={() => setAll(true)}>+{cards.length - VISIBLE} pessoas</button></li>}
    </ul>}
    {open && <ContributorBanner card={open} onClose={() => setOpen(undefined)} />}
  </section>
}

/** Banner público: nome, foto, função e contribuições neste livro. Nada mais. */
export function ContributorBanner({ card, onClose }: { card: ContributorCard; onClose: () => void }) {
  return <DialogBackdrop onDismiss={onClose}>
    <div className="dialog contributor-banner">
      <div className="contributor-banner-cover" aria-hidden="true" />
      <div className="contributor-banner-body">
        <Avatar name={card.displayName} url={card.avatarUrl} size="xl" />
        <h2>{card.displayName}{card.isYou && <span className="badge outline">Você</span>}</h2>
        {card.handle && <p className="profile-handle">@{card.handle}</p>}
        <p className="contributor-role">{card.role}</p>
        {card.contributions != null && <>
          <p className="contributor-count"><strong>{card.contributions.toLocaleString('pt-BR')}</strong> {card.contributions === 1 ? 'contribuição' : 'contribuições'} neste livro</p>
          <small>Trabalhos salvos e validações de linhas neste livro.</small>
        </>}
      </div>
      <div className="dialog-footer">
        {card.isYou && <Link className="secondary-button" to="/perfil" onClick={onClose}>Abrir meu perfil</Link>}
        {!card.isYou && card.profileVisible && <Link className="secondary-button" to={`/pesquisadores/${card.userId}`} onClick={onClose}>Abrir perfil</Link>}
        <button className="primary-button" type="button" onClick={onClose}>Fechar</button>
      </div>
    </div>
  </DialogBackdrop>
}
