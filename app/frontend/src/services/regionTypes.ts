import { apiDataService, type RegionType } from './dataService'
import { recordComponentLabels } from '../utils/documentLayers'
import { regionTypeLabels } from '../utils/format'

// Categorias de área vindas do banco (region_types). O rótulo é
// registrado nos mapas de labels em tempo de execução para que painéis e
// listas existentes exibam o nome certo sem refactor.
let cache: Promise<RegionType[]> | undefined
// Nomes definidos pelo modelo documental (docs/human/algorithms/segmentacao-semantica.md): a área
// inteira é o «Registro paroquial»; a área ainda sem função, «Área sem classificação».
const CANONICAL_LABELS = new Set(['record', 'unclassified'])

export function ensureRegionTypes(): Promise<RegionType[]> {
  cache ??= apiDataService.listRegionTypes().then(rows => {
    for (const row of rows) {
      if (row.label_pt && !CANONICAL_LABELS.has(row.code)) regionTypeLabels[row.code] = row.label_pt
    }
    return rows
  }).catch(error => {
    cache = undefined
    throw error
  })
  return cache
}

// Categorias do banco que podem ser componentes de um registro e ainda não
// constam nos rótulos embutidos — ou seja, as criadas pelo usuário.
export function customRegionTypeOptions(types: RegionType[]): RegionType[] {
  return types.filter(type =>
    type.relation === 'componente documental'
    && !(type.code in recordComponentLabels)
    && type.code !== 'unclassified')
}
