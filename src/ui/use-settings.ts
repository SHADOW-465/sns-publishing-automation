import { useSyncExternalStore } from 'react'
import { houseSettings, subscribeSettings, type HouseSettings } from '../engine/settings.ts'

/** Reactive house settings: re-renders any mounted component immediately when Settings changes. */
export function useHouseSettings(): HouseSettings {
  return useSyncExternalStore(subscribeSettings, houseSettings, houseSettings)
}
