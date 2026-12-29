import { recordComponentLabels } from '../../utils/documentLayers'
import { DocumentSemanticsHelp } from './DocumentSemanticsHelp'
import { CheckCircle2, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'

import { apiDataService } from '../../services/dataService'
import type { Annotation, DocumentRecord, Page, PredictionAction, Scribe, VerificationStatus } from '../../types/domain'
import { polygonBounds } from '../../utils/geometry'
import { recordTypeOntologyLabels, regionTypeLabels } from '../../utils/format'
import { regionColor } from '../../utils/regionColors'
import { useAccountAccess } from '../auth/AccountAccess'
import { joinTokens } from '../../utils/tokens'

const FRAGMENT_ROLES: Record<string, string> = {
  start: 'Parte inicial',
  continuation: 'Continuação',
  end: 'Parte final',
}

const SCRIBE_ROLES = ['Paróco', 'Presbítero', 'Escrivão', 'Oficial do registro', 'Governador civil', 'Capelão', 'Coadjutor']

function ScribeFields({ annotation, onScribeChange }: {
  annotation: Annotation
  onScribeChange?: (scribeId: string | null, role: string) => void
}) {
  const [scribes, setScribes] = useState<Scribe[]>([])
  useEffect(() => {
    apiDataService.listScribes().then(setScribes).catch(() => {})
  }, [])
  if (!onScribeChange) return null
  return (
    <>
      <label className="transcription-field">
        <span>Escriba</span>
        <select
          onChange={event => onScribeChange(event.target.value || null, annotation.scribeRole ?? '')}
          value={annotation.scribeId ?? ''}
        >
          <option value="">— não atribuído —</option>
          {scribes.map(scribe => <option key={scribe.id} value={scribe.id}>{scribe.name}</option>)}
        </select>
        <small>Quem escreveu esta área — base para treinar a IA por mão de escrita.</small>
      </label>
      <label className="transcription-field">
        <span>Função</span>
        <input
          list="scribe-role-suggestions"
          onChange={event => onScribeChange(annotation.scribeId ?? null, event.target.value)}
          onBlur={event => onScribeChange(annotation.scribeId ?? null, event.target.value.trim())}
          placeholder="Ex.: Paróco"
          spellCheck={false}
          value={annotation.scribeRole ?? ''}
        />
        <datalist id="scribe-role-suggestions">
          {SCRIBE_ROLES.map(role => <option key={role} value={role} />)}
        </datalist>
        <small>O cargo com que o escriba se apresenta nesta área.</small>
      </label>
    </>
  )
}

export function TranscriptionEditor({ page, annotation, words = [], onChange, onStatus, onPredictionDecision, onRegionType, onRecordType, bookRecordType, onFlush, openRecords = [], onLinkRecord, onScribeChange, onFragmentPatch, onSeparate, onComponentRecord }: {
  page: Page
  annotation: Annotation
  words?: Annotation[]
  onChange: (text: string) => void
  onStatus: (status: VerificationStatus) => void
  onPredictionDecision?: (action: PredictionAction) => void
  onRegionType?: (regionType: string | undefined) => void
  onRecordType?: (recordType: string) => void
  bookRecordType?: string
  onFlush?: () => void
  openRecords?: DocumentRecord[]
  onLinkRecord?: (continuesId: string | null) => void
  onScribeChange?: (scribeId: string | null, role: string) => void
  onFragmentPatch?: (regionId: string, patch: { fragmentOrder?: number; fragmentRole?: string }) => void
  onComponentRecord?: (recordId: string | undefined) => void
  onSeparate?: () => void
}) {
  const { admin } = useAccountAccess()
  const bounds = polygonBounds(annotation.polygon)
  const canTranscribe = annotation.type === 'line' || annotation.type === 'word'
  // Recalculado a cada render: categorias criadas pelo usuário entram em
  // regionTypeLabels em tempo de execução (services/regionTypes).
  const REGION_TYPES = Object.keys(regionTypeLabels)
  const [showLinkPicker, setShowLinkPicker] = useState(false)
  useEffect(() => { setShowLinkPicker(false) }, [annotation.id])
  const composedLineText = annotation.type === 'line'
    ? joinTokens(words.map(word => word.correctedText ?? word.predictedText ?? '')).replace(/\s+/g, ' ').trim()
    : ''

  if (annotation.type === 'region') {
    return (
      <div className="transcription-editor">
        <DocumentSemanticsHelp />
        <p className="annotation-provenance">{annotation.origin === 'human' ? 'Marcação manual' : annotation.origin === 'auto_suggestion' ? 'Sugestão automática — revisar' : annotation.origin ? 'Marcação automática' : 'Origem não informada'}</p>
        <div className="transcription-empty">
          <Sparkles size={18} />
          <p>Área física independente: classifique como texto principal (obrigatório em batismos, casamentos e óbitos), componente adicional ou elemento de página/livro. Confirme abaixo a unidade documental quando houver evidência.</p>
        </div>
        <label className="transcription-field">
          <span>Tipo de área</span>
          <span className="region-type-input">
            <i className="region-color-dot" style={{ background: regionColor(annotation.regionType) }} />
            <select aria-label="Tipo de área" value={annotation.regionType ?? ''} onChange={e => onRegionType?.(e.target.value || undefined)}>
              <option value="">Ainda não classificado</option>
              <optgroup label="Componentes de um registro">{Object.entries(recordComponentLabels).map(([code,label]) => <option key={code} value={code}>{label}</option>)}</optgroup>
              <optgroup label="Página, livro e outras classificações">{REGION_TYPES.filter(code => !(code in recordComponentLabels)).map(code => <option key={code} value={code}>{regionTypeLabels[code]}</option>)}</optgroup>
              {annotation.regionType && !REGION_TYPES.includes(annotation.regionType) && <option value={annotation.regionType}>{regionTypeLabels[annotation.regionType] ?? annotation.regionType} (personalizada)</option>}
            </select>
          </span>
          <datalist id="region-type-suggestions">
            {REGION_TYPES.map(code => <option key={code} value={code}>{regionTypeLabels[code]}</option>)}
          </datalist>
          <small>Cada componente conserva seu polígono, suas linhas e palavras. Componentes sem conteúdo textual não precisam de linhas.</small>
          {annotation.suggestedType && annotation.suggestedType !== 'MainZone' && (
            <small>Sugestão do segmentador: {annotation.suggestedType}</small>
          )}
        </label>
        {onComponentRecord && !['page_number', 'folio_number', 'page_heading', 'page_annotation', 'cover_title', 'book_metadata'].includes(annotation.regionType ?? '') && (
          <label className="transcription-field">
            <span>Registro ao qual este trecho pertence</span>
            <select value={annotation.recordId ?? ''} onChange={event => onComponentRecord(event.target.value || undefined)}>
              <option value="">Sem vínculo confirmado</option>
              {openRecords.map(record => <option key={record.id} value={record.id}>{record.displayLabel ?? `${recordTypeOntologyLabels[record.recordType] ?? record.recordType}${record.recordLabel ? ` — ${record.recordLabel}` : ''}`}</option>)}
            </select>
            <small>Escolha o registro somente quando tiver certeza. O contorno deste trecho continua separado dos demais.</small>
          </label>
        )}
        <ScribeFields annotation={annotation} onScribeChange={onScribeChange} />
        <div className="review-actions">
          <button className="verify-button" onClick={() => onStatus('verified')} type="button"><CheckCircle2 size={15} /> Marcar revista</button>
        </div>
      </div>
    )
  }

  if (annotation.type === 'record') {
    const continued = Boolean(annotation.continuesRecordId)
    const continueTargets = openRecords.filter(record =>
      record.id !== annotation.id && record.id !== annotation.recordId)
    const fragmentCount = annotation.recordPages?.length ?? 0
    return (
      <div className="transcription-editor">
        <DocumentSemanticsHelp />
        <p className="annotation-provenance">{annotation.origin === 'human' ? 'Marcação manual' : annotation.origin === 'auto_suggestion' ? 'Sugestão automática — revisar' : annotation.origin ? 'Marcação automática' : 'Origem não informada'}</p>
        <div className="transcription-empty">
          <Sparkles size={18} />
          <p>Unidade documental: {recordTypeOntologyLabels[annotation.recordType ?? 'other'] ?? annotation.recordType}. Cada componente mantém sua própria área. Confirme o tipo e os vínculos; proximidade não determina pertencimento.</p>
        </div>
        {fragmentCount > 0 && (
          <div className="transcription-field">
            <span>Este assento aparece em ({fragmentCount} {fragmentCount === 1 ? 'lugar' : 'lugares'})</span>
            <ul className="fragment-list">
              {annotation.recordPages!.map((recordPage, index) => (
                <li key={recordPage.regionId ?? `${recordPage.pageId}-${index}`} className={recordPage.regionId === annotation.id ? 'is-current' : ''}>
                  <Link to={`/viewer/${recordPage.pageId}`}>
                    Pág. {recordPage.pageNumber ?? '?'}
                  </Link>
                  <small>
                    {recordPage.fragmentRole ? FRAGMENT_ROLES[recordPage.fragmentRole] ?? recordPage.fragmentRole : `Parte ${index + 1}`}
                  </small>
                  {onFragmentPatch && recordPage.regionId && fragmentCount > 1 && (
                    <input
                      className="fragment-order-input"
                      min={1}
                      onChange={event => {
                        const value = event.target.valueAsNumber
                        onFragmentPatch(recordPage.regionId!, {
                          fragmentOrder: Number.isFinite(value) && value > 0 ? value : undefined,
                        })
                      }}
                      placeholder={String(index + 1)}
                      title="Ordem desta parte dentro do assento"
                      type="number"
                      value={recordPage.fragmentOrder ?? ''}
                    />
                  )}
                </li>
              ))}
            </ul>
            <small>As linhas de todas as partes entram na mesma transcrição e validação. A ordem define como o texto é lido.</small>
          </div>
        )}
        {continued && (
          <p className="predicted-text">
            Esta parte pertence ao assento {(() => {
              const target = openRecords.find(record => record.id === annotation.continuesRecordId)
              if (!target) return 'iniciado noutro lugar'
              if (target.displayLabel) {
                return `«${target.seq ? `Nº ${target.seq} · ` : ''}${target.displayLabel}»`
              }
              const label = recordTypeOntologyLabels[target.recordType] ?? target.recordType
              const detail = target.recordLabel
              return `«${label}${target.seq ? ` Nº ${target.seq}` : ''}${detail ? ` — ${detail}` : ''}»`
            })()} — é o mesmo assento, não um novo.
          </p>
        )}
        <label className="transcription-field">
          <span>Tipo de registro</span>
          <select
            onChange={event => onRecordType?.(event.target.value)}
            value={annotation.recordType ?? 'other'}
          >
            {Object.entries(recordTypeOntologyLabels).map(([code, label]) => (
              <option key={code} value={code}>{label}</option>
            ))}
          </select>
          {annotation.recordType === 'other' && bookRecordType && bookRecordType !== 'other' && (
            <button
              className="secondary-button"
              onClick={() => onRecordType?.(bookRecordType)}
              type="button"
            >Usar «{recordTypeOntologyLabels[bookRecordType] ?? bookRecordType}» — tipo do livro</button>
          )}
          <small>Confirme a tipologia da unidade. Registros genealógicos exigem texto principal (main_text) antes da validação; componentes adicionais são áreas independentes.</small>
        </label>
        {onLinkRecord && openRecords.length > 0 && (
          <div className="transcription-field">
            <button
              className="secondary-button"
              onClick={() => setShowLinkPicker(current => !current)}
              type="button"
            >{showLinkPicker ? 'Fechar' : continued || fragmentCount > 1 ? 'Corrigir vínculo deste trecho' : 'Ligar a outro assento…'}</button>
            {showLinkPicker && (
              <>
                <select
                  onChange={event => {
                    onLinkRecord(event.target.value || null)
                    if (event.target.value) setShowLinkPicker(false)
                  }}
                  value={annotation.continuesRecordId ?? ''}
                >
                  <option value="">— assento independente —</option>
                  {continueTargets.map(record => (
                    <option key={record.id} value={record.id}>
                      {record.seq ? `Nº ${record.seq} · ` : ''}
                      {record.displayLabel ?? `${recordTypeOntologyLabels[record.recordType] ?? record.recordType}${record.recordLabel ? ` — ${record.recordLabel}` : ''}`}
                    </option>
                  ))}
                </select>
                <small>Use quando o retângulo foi desenhado como assento novo mas na verdade é parte de outro que já começou.</small>
              </>
            )}
          </div>
        )}
        {onSeparate && (continued || fragmentCount > 1) && (
          <button
            className="secondary-button"
            onClick={onSeparate}
            type="button"
          >Separar deste assento — vira um assento próprio</button>
        )}
        <ScribeFields annotation={annotation} onScribeChange={onScribeChange} />
        <div className="review-actions">
          <label><span>Estado de revisão</span><select onChange={event => onStatus(event.target.value as VerificationStatus)} value={annotation.status}><option value="pending">Pendente</option><option value="in_review">Em revisão</option><option value="verified">Verificada</option></select></label>
          <button className="verify-button" onClick={() => onStatus('verified')} type="button"><CheckCircle2 size={15} /> Marcar revista</button>
        </div>
      </div>
    )
  }

  if (!canTranscribe) {
    return (
      <div className="transcription-empty">
        <Sparkles size={18} />
        <p>Selecione uma linha ou palavra para editar a transcrição.</p>
      </div>
    )
  }

  return (
    <div className="transcription-editor">
        <DocumentSemanticsHelp />
      <div className="line-crop" style={{ aspectRatio: `${Math.max(bounds.width, 1)} / ${Math.max(bounds.height, 1)}` }}>
        <img
          alt="Recorte ampliado da linha selecionada"
          src={page.imageUrl}
          style={{
            left: `${-(bounds.x / Math.max(bounds.width, 1)) * 100}%`,
            top: `${-(bounds.y / Math.max(bounds.height, 1)) * 100}%`,
            width: `${(page.width / Math.max(bounds.width, 1)) * 100}%`,
          }}
        />
      </div>
      {admin && <div className="confidence-row"><span><Sparkles size={14} /> Reconhecimento automático</span><strong>{annotation.confidence ? `${Math.round(annotation.confidence * 100)}%` : '—'}</strong></div>}
      {annotation.type === 'line' ? (
        <>
          <p className="predicted-text"><strong>Predição do modelo:</strong> {annotation.predictedText || 'Sem predição disponível.'}</p>
          <label className="transcription-field">
            <span>Transcrição desta linha</span>
            <textarea onBlur={onFlush} onChange={event => onChange(event.target.value)}
              placeholder="Transcreva a linha…" rows={4} spellCheck={false}
              value={annotation.correctedText ?? composedLineText} />
            <small>O texto da linha e os textos das palavras permanecem independentes.</small>
          </label>
          {annotation.predictedText && <div className="review-actions">
            <button className="secondary-button" type="button" onClick={() => onPredictionDecision?.('accepted')}>Aceitar predição</button>
            <button className="secondary-button" type="button" onClick={() => onPredictionDecision?.('rejected')}>Rejeitar predição</button>
            {annotation.predictionAction && <small>Ação registrada: {annotation.predictionAction === 'accepted' ? 'aceite' : annotation.predictionAction === 'edited' ? 'editada' : 'rejeitada'}.</small>}
          </div>}
        </>
      ) : (
        <>
          <p className="predicted-text">{annotation.predictedText || 'Sem texto reconhecido.'}</p>
          <label className="transcription-field">
            <span>Transcrição corrigida</span>
            <textarea
              onBlur={onFlush}
              onChange={event => onChange(event.target.value)}
              placeholder="Transcreva exatamente como aparece no documento…"
              rows={5}
              spellCheck={false}
              value={annotation.correctedText ?? ''}
            />
            <small>Grafia histórica, abreviaturas e acentuação são preservadas.</small>
          </label>
        </>
      )}
      <div className="review-actions">
        <label><span>Estado de revisão</span><select onChange={event => onStatus(event.target.value as VerificationStatus)} value={annotation.status}><option value="pending">Pendente</option><option value="in_review">Em revisão</option><option value="verified">Verificada</option></select></label>
        <button className="verify-button" onClick={() => onStatus('verified')} type="button"><CheckCircle2 size={15} /> Marcar revista</button>
      </div>
    </div>
  )
}
