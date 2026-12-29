import type { Place } from '../../types/domain'

export interface LocalPhoto {
  src: string
  title: string
  year?: number
  author: string
  source: string
  license?: string
  rightsUrl?: string
}

export interface LocalHistory {
  photos?: LocalPhoto[]
  source?: string
  summary?: string
  story?: string
  names?: string[]
  events?: [number, string, string][]
  territory?: string
  churches?: string[]
  patron?: string
  customs?: string
  celebrations?: [string, string][]
  census?: { year: number; total: number; source: string; note?: string }
}

// Unidades civis por código oficial. Lugares, paróquias e cemitérios por UUID próprio.
// A primeira foto é a capa. As restantes são consultáveis no arquivo de imagens.
const censusSource = 'https://valpacos.pt/cmvalpacos/uploads/document/file/3898/e8_pmac_valpacos_v01.pdf#page=17'
const entries: Record<string, LocalHistory> = {
  'concelho_atual:1712': {
    census: {year: 2021, total: 14701, source: censusSource, note: 'Em 2011, o concelho tinha 16 882 residentes. A população diminuiu 12,9% em dez anos.'},
  },
  'freguesia_atual:171220': {
    source: 'https://santavalha.com/freguesia/',
    summary: 'A cerca de 10 km de Valpaços, Santa Valha estende-se até ao rio Rabaçal. A sua paróquia já era mencionada nas Inquirições de 1258.',
    territory: 'O rio Rabaçal marca o limite oriental. A descrição local identifica também Pardelinha e Gorgoço. Para os limites administrativos vigentes, consulte a carta da DGT.',
    story: 'A data da fundação é desconhecida. A história local associa os primeiros povoamentos aos montes de Santa Olaia e do Crasto, uma hipótese que distingue dos testemunhos escritos medievais. Nas fontes antigas, o nome da povoação e o da freguesia nem sempre coincidem.',
    names: ['Santaala e Santala · 1258', 'Santa Olaia · designação da freguesia em 1655', 'Santa Ovaia · hipótese local, sem data confirmada'],
    events: [
      [1258, 'Referência medieval', 'As Inquirições mencionam a igreja e a paróquia de Santaala nas Terras de Rio Livre.'],
      [1655, 'O lugar e a freguesia', 'Uma referência documental distingue Santa Valha, o lugar, de Santa Olaia, a freguesia.'],
      [1657, 'Igreja matriz', 'O relato local atribui a construção da igreja ao abade Nuno Álvares.'],
      [1697, 'Capela de São Miguel', 'A reconstrução é associada ao abade Martim Velho Barreto.'],
      [1758, 'Memórias Paroquiais', 'O abade Domingos Gonçalves descreve o território e a vida da comunidade.'],
    ],
    churches: ['Igreja Matriz de Santa Valha'],
    patron: 'Santa Eulália de Mérida',
    customs: 'A tradição associa a padroeira ao antigo nome Santa Olaia. Há diferentes hipóteses sobre a chegada da imagem à igreja matriz. São Caetano preside à festa de agosto.',
    celebrations: [['17 jan', 'Santo Antão · Pardelinha'], ['2.º domingo de agosto', 'São Caetano · Santa Valha'], ['24 ago', 'São Bartolomeu · Gorgoço'], ['4 dez', 'Santa Bárbara · Gorgoço']],
    census: { year: 2021, total: 317, note: 'Em 2011, a freguesia tinha 415 residentes. A população diminuiu 23,6% em dez anos.', source: censusSource },
    photos: [{
      src: '/geografia/santa-valha.jpg', title: 'Igreja Matriz de Santa Valha', year: 2019,
      author: 'Reis Quarteu', source: 'https://commons.wikimedia.org/wiki/File:Igreja_Matriz_de_Santa_Valha_01.jpg',
      license: 'CC BY-SA 4.0', rightsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    }],
  },
}

export function localHistory(place?: Place): LocalHistory | undefined {
  if (!place) return
  const code = place.kind === 'distrito_atual' ? place.distrito_code
    : place.kind === 'concelho_atual' ? place.concelho_code : place.freguesia_code
  return entries[place.id] ?? entries[place.kind + ':' + code]
}
