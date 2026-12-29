import type { Annotation } from '../types/domain'

const conflict = () => new Error('Esta marcação também mudou no servidor. Seu rascunho foi preservado. Compare com a versão atual antes de continuar.')

/** Reapply local edits only when the same annotation has not also changed.
 * Server additions and edits to other annotations must never be overwritten.
 */
export function reconcileDeletion(
  base: Annotation[], local: Annotation[], remote: Annotation[], deletedIds: string[],
  fingerprint: (annotation: Annotation) => string,
): Annotation[] {
  const original = new Map(base.map(a => [a.id, a]))
  const desired = new Map(local.map(a => [a.id, a]))
  const latest = new Map(remote.map(a => [a.id, a]))
  const same = (a?: Annotation, b?: Annotation) => a === b || Boolean(a && b && fingerprint(a) === fingerprint(b))
  for (const id of deletedIds) {
    const before = original.get(id), current = latest.get(id)
    if (before && current && !same(before, current)) throw conflict()
  }
  const result: Annotation[] = []
  for (const id of new Set([...latest.keys(), ...desired.keys(), ...original.keys()])) {
    const before = original.get(id), ours = desired.get(id), theirs = latest.get(id)
    if (same(ours, before)) {
      if (theirs) result.push(theirs)
    } else if (same(theirs, before) || same(ours, theirs)) {
      if (ours) result.push(ours)
    } else throw conflict()
  }
  const ids = new Set(result.map(a => a.id))
  // Linhas da reserva técnica podem apontar para uma área que o servidor
  // omite da lista. Só um vínculo órfão introduzido pela edição é conflito.
  if (result.some(a => a.parentId && !ids.has(a.parentId) &&
    (latest.get(a.id)?.parentId !== a.parentId || latest.has(a.parentId)))) throw conflict()
  return result
}

/** Apply a confirmed deletion even when another local edit arrived during
 * the request. Base/current have already had the deleted IDs detached.
 * New local edits remain pending; server normalization applies elsewhere.
 */
export function applyDeletionResult(
  base: Annotation[], current: Annotation[], saved: Annotation[],
  fingerprint: (annotation: Annotation) => string,
): Annotation[] {
  const before = new Map(base.map(a => [a.id, a]))
  const local = new Map(current.map(a => [a.id, a]))
  const result: Annotation[] = []
  const seen = new Set<string>()
  for (const remote of saved) {
    seen.add(remote.id)
    const original = before.get(remote.id), ours = local.get(remote.id)
    if (original && !ours) continue
    result.push(ours && (!original || fingerprint(ours) !== fingerprint(original)) ? ours : remote)
  }
  for (const ours of current) {
    if (!seen.has(ours.id) && !before.has(ours.id)) result.push(ours)
  }
  return result
}

/** Preserva o texto e a classificação atuais ao reaplicar a geometria local. */
export function reconcileGeometry(base: Annotation[], local: Annotation[], remote: Annotation[]): Annotation[] {
  const geometry = (row: Annotation) => JSON.stringify([
    row.type, row.polygon, row.baseline ?? [], row.parentId ?? null, row.readingOrder,
  ])
  const latest = new Map(remote.map(row => [row.id, row]))
  return reconcileDeletion(base, local, remote, [], geometry).map(row => {
    const current = latest.get(row.id)
    if (!current || current === row) return row
    return { ...current, polygon: row.polygon, baseline: row.baseline, parentId: row.parentId, readingOrder: row.readingOrder }
  })
}
