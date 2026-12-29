// Junta palavras e sinais no texto da linha (mesma regra de src/segmentation/tokens.py):
// a pontuação com contorno próprio cola na palavra — «Maria» «,» «filha» → «Maria, filha».
const CLOSING = new Set(Array.from('.,;:!?)]}»”’…-=¬'))
const OPENING = new Set(Array.from('([{«“‘'))
const JOINING = new Set(Array.from("'’")) // apóstrofo de elisão: «d'abril»

export function joinTokens(texts: string[]): string {
  let out = ''
  let previous = ''
  for (const raw of texts) {
    const text = (raw ?? '').trim()
    if (!text) continue
    const single = text.length === 1
    const glue = !out || (single && (CLOSING.has(text) || JOINING.has(text)))
      || (previous.length === 1 && (OPENING.has(previous) || JOINING.has(previous)))
    out += glue ? text : ` ${text}`
    previous = text
  }
  return out
}
