import { createContext, useContext } from 'react'
import type { OrganizationHierarchy } from '../../types/domain'
import type { TerritoryIndex, TimeMode, GeoTab, RegistrySection } from './shared'

export interface AtlasFocus { code: string; nonce: number }

export interface GeographyContextValue {
  data: OrganizationHierarchy
  index: TerritoryIndex
  tab: GeoTab
  setTab: (tab: GeoTab) => void
  selectedId: string
  selectPlace: (id: string) => void
  timeMode: TimeMode
  setTimeMode: (mode: TimeMode) => void
  timelineYear: number
  setTimelineYear: (year: number) => void
  asOf: number | null
  compareCurrent: boolean
  setCompareCurrent: (value: boolean) => void
  registrySection: RegistrySection
  setRegistrySection: (section: RegistrySection) => void
  reload: () => Promise<void>
  atlasFocus: AtlasFocus | null
  focusAtlas: (code: string) => void
  recents: { id: string; name: string }[]
  /** Ajusta recorte para linha do tempo num ano e salta para o Atlas — update atómico. */
  focusTimelineYear: (year: number) => void
}

export const GeographyContext = createContext<GeographyContextValue | null>(null)

export function useGeography(): GeographyContextValue {
  const value = useContext(GeographyContext)
  if (!value) throw new Error('useGeography fora do GeographyPage')
  return value
}
