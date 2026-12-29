import { useState, type FormEvent } from 'react'
import { community, reportLabels, type CommunityCategory, type ModerationAction, type ReportReason } from '../../services/communityService'
import { DialogBackdrop } from '../ui/DialogBackdrop'
import { useNotifications } from '../ui/Notifications'
import { errorText, ForumError } from './CommunityUI'

export type ForumAction = { kind: 'report'; replyId?: string } | {
  kind: 'moderate'; action: ModerationAction; replyId?: string; reportId?: string
}

export const moderationLabels: Record<ModerationAction, string> = {
  hide: 'Ocultar conteúdo', restore: 'Restaurar conteúdo', close: 'Encerrar discussão', open: 'Reabrir discussão',
  categorize: 'Alterar categoria', dismiss_report: 'Arquivar denúncia',
}

export function ForumActionDialog({ id, selection, categories = [], onClose, onSaved }: {
  id: string; selection: ForumAction; categories?: CommunityCategory[]; onClose: () => void; onSaved: () => void
}) {
  const [reason, setReason] = useState('')
  const [kind, setKind] = useState<ReportReason>('inadequado')
  const [category, setCategory] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { notify } = useNotifications()
  const reporting = selection.kind === 'report'
  const title = reporting ? 'Denunciar conteúdo' : moderationLabels[selection.action]

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try {
      if (reporting) await community.report(id, { reply_id: selection.replyId, reason: kind, note: reason })
      else await community.moderate(id, { action: selection.action, reply_id: selection.replyId, report_id: selection.reportId,
        reason, category_key: category || undefined })
      notify({ title: reporting ? 'Denúncia enviada à moderação' : 'Ação de moderação registrada', tone: 'success' })
      onSaved()
    } catch (failure) { setError(errorText(failure)) }
    finally { setBusy(false) }
  }

  return <DialogBackdrop onDismiss={busy ? undefined : onClose}>
    <div className="dialog forum-dialog">
      <h2>{title}</h2>
      <form className="forum-form" onSubmit={save}>
        <fieldset disabled={busy}>
          {reporting && <label>Motivo<select value={kind} onChange={event => setKind(event.target.value as ReportReason)}>
            {Object.entries(reportLabels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>}
          {!reporting && selection.action === 'categorize' && <label>Nova categoria<select required value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">Selecione uma categoria</option>
            {categories.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
          </select></label>}
          <label>{reporting ? 'Detalhes (opcional)' : 'Motivo da ação'}
            <textarea rows={4} maxLength={500} required={!reporting} minLength={reporting ? undefined : 3} value={reason} onChange={event => setReason(event.target.value)} />
          </label>
          {error && <ForumError message={error} />}
          <div className="forum-form-actions">
            <button className="secondary-button" type="button" onClick={onClose}>Cancelar</button>
            <button className="primary-button" type="submit">{busy ? 'Salvando…' : reporting ? 'Enviar denúncia' : 'Confirmar ação'}</button>
          </div>
        </fieldset>
      </form>
    </div>
  </DialogBackdrop>
}
