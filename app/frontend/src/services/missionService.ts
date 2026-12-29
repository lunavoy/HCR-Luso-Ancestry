import { getAuthClient } from './authClient'

/** Missão da Videira: um batismo do contorno até a Vila 3D (docs/human/product/plano-jornada-videira.md). */
export interface Mission {
  id: string
  status: 'active' | 'done' | 'abandoned'
  step: number
  step_label: string
  stage: 'regions' | 'lines' | 'words' | null
  document: { id: string; title: string }
  page: { id: string; number: number | null; width: number | null; height: number | null }
  region_id: string
  record_id: string | null
  person_id: string | null
  village: { place_id: string | null; name: string | null; path?: string[] }
  counts: Partial<Record<'regions' | 'lines' | 'words' | 'infos', number>>
  progress?: { total: number; confirmed: number; resolved: number }
  basics?: { baptized_given_name: string | null; place: string | null; event_datetime: string | null; event_date: string | null }
  completed_at?: string | null
}

export interface MissionPlaque extends Mission {
  name: string | null
  date_label: string | null
  year: number | null
  place: string | null
  contributor: string
}

export interface MissionMention { line_id?: string | null; token_start?: number; token_end?: number; text: string }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const session = (await (await getAuthClient()).auth.getSession()).data.session
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}), ...init?.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = typeof body.detail === 'string' ? body.detail : Array.isArray(body.detail) ? body.detail[0]?.msg : undefined
    throw new Error(detail || `Erro ${response.status}`)
  }
  return response.json()
}

export const getCurrentMission = () => call<Mission | null>('/missions/current')
export const startMission = () => call<Mission>('/missions/start', { method: 'POST' })
export const skipMission = (id: string) => call<Mission>(`/missions/${id}/skip`, { method: 'POST' })
export const advanceMission = (id: string) => call<Mission>(`/missions/${id}/advance`, { method: 'POST' })
export const tagMission = (id: string, isBaptism: boolean) => call<Mission>(`/missions/${id}/tag`, {
  method: 'POST', body: JSON.stringify({ is_baptism: isBaptism, main_text: true }),
})
export const saveMissionBasics = (id: string, fields: { baptized_given_name: string; place: string; event_datetime: string }, mentions: Record<string, MissionMention[]>) =>
  call<Mission>(`/missions/${id}/basics`, { method: 'PUT', body: JSON.stringify({ ...fields, mentions }) })
export const saveMissionDate = (id: string, day: number, month: number, year: number) =>
  call<Mission>(`/missions/${id}/date`, { method: 'PUT', body: JSON.stringify({ day, month, year }) })
export const getMissionPlaque = (id: string) => call<MissionPlaque>(`/missions/${id}/plaque`)

/** Textos de cada passo: o que fazer, como saber que acertou, erro comum. */
export const MISSION_STEPS: { title: string; short: string; goal: string; howto: string[] }[] = [
  { title: 'Contornar o registro', short: 'Contorno', goal: 'O contorno deve cobrir o batismo inteiro: do começo do texto até a última linha, sem a nota da margem e sem o registro vizinho.',
    howto: ['Olhe o contorno colorido sobre a imagem.', 'Se estiver certo, clique em “Está correta”.', 'Se cortar ou passar do registro, clique em “Ajustar” e arraste os pontos.', 'Depois de conferir, clique em “Concluir este passo”.'] },
  { title: 'Dizer o que é', short: 'Etiqueta', goal: 'Confirme que este contorno é o texto principal de um Registro de Batismo.',
    howto: ['Leia o começo do texto: batismos costumam começar com “Aos … dias do mez…” e falam em “baptisei”.', 'Se for um batismo, escolha “Registro de Batismo”.', 'Se for outra coisa, peça outro registro.'] },
  { title: 'Conferir as linhas', short: 'Linhas', goal: 'Cada linha escrita tem a sua faixa. Ela não pode “sangrar”: pegar o traço da linha de cima ou de baixo, ou sair do registro.',
    howto: ['Para cada faixa: se cobre só a sua linha, “Está correta”.', 'Se pega a linha vizinha, “Ajustar” e puxe a borda.', 'Faixa duplicada ou vazia: “Excluir”.'] },
  { title: 'Conferir as palavras', short: 'Palavras', goal: 'Cada palavra tem o seu contorno, sem cortar letras e sem juntar duas palavras.',
    howto: ['Para cada contorno: se envolve uma palavra inteira, “Está correta”.', 'Se corta letras ou junta palavras, “Ajustar”.'] },
  { title: 'Encontrar 3 informações', short: 'Informações', goal: 'Encontre no texto o nome de quem foi batizado, o local e a data do batismo.',
    howto: ['Escolha o que vai marcar (nome, local ou data).', 'Clique nas palavras do texto que dizem isso.', 'Corrija a escrita se a IA leu errado — mantenha a grafia antiga.'] },
  { title: 'Escrever a data certa', short: 'Data', goal: 'A data está escrita por extenso. Escreva em números para o computador entender.',
    howto: ['Leia a data marcada no passo anterior.', 'Preencha dia, mês e ano em números.', 'Ex.: “dezenove dias do mez de janeiro … mil novecentos e tres” = 19/01/1903.'] },
]

/** Exemplo resolvido (batismo de José Maria, Tinhela, 1903): só leitura, nada é gravado. */
export interface MissionExample {
  page_id: string
  lines: { id: string; polygon: number[][]; text: string }[]
  marks: { field: 'baptized_given_name' | 'place' | 'event_datetime'; line_id: string; token_start: number; token_end: number; text: string }[]
  values: { baptized_given_name: string | null; place: string | null; event_datetime: string | null }
  date: { day: number; month: number; year: number }
}
export const getMissionExample = () => call<MissionExample>('/missions/example')
