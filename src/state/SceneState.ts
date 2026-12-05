import { atom } from 'jotai'
import { Scene } from '../model/Scene'
import { allSpritesState, copiedSpritesState, selectedSpriteIdsState } from './SpritesState'
import { SceneMeta } from '../model/SceneMeta'
import { assetsState, defaultPropertiesState } from './AssetsState'
import { Assets } from '../model/Assets'
import { DefaultProperties } from '../model/DefaultProperties'
import { Sprites } from '../model/Sprites'

/**
 * Meta information about the scene
 */

export const sceneMetaState = atom<SceneMeta>(SceneMeta.default())

export const sceneAbsolutePathSelector = atom((get) => get(sceneMetaState).absolutePath)

export const sceneAbsoluteFilePath = atom((get) => {
  const { absolutePath, sceneFileName } = get(sceneMetaState)

  return `${absolutePath}/${sceneFileName}`
})

export const isSceneLoadedState = atom(
  (get) => get(sceneMetaState).hasLoaded,
  (_get, set, hasLoaded: boolean) => {
    set(sceneMetaState, (oldValue) => ({ ...oldValue, hasLoaded }))
  },
)

/**
 * Scene itself
 */

export const sceneState = atom<Scene>(Scene.default())

export const sceneNameSelector = atom((get) => get(sceneState).name)

export const isSceneOpenState = atom((get) => get(sceneState).name !== Scene.default().name)

/**
 * Resets all editor state that belongs to the currently open scene.
 *
 * This is the single reset seam used at the start of a scene load (and by
 * New/Close scene): the sprite list, the selected ids and the copy cache are
 * all cleared together so that a previous scene can never leak into the
 * next one or be pasted after its sprites are gone.
 */
export const resetSceneEditorAction = atom(null, (_get, set) => {
  set(isSceneLoadedState, false)
  set(sceneState, Scene.default())
  set(sceneMetaState, SceneMeta.default())
  set(assetsState, Assets.default())
  set(allSpritesState, Sprites.default())
  set(selectedSpriteIdsState, [])
  set(copiedSpritesState, Sprites.default())
  set(defaultPropertiesState, DefaultProperties.default())
})

/**
 * Export
 */

export const sceneFileDataSelector = atom<Scene>((get) => ({
  ...get(sceneState),
  defaultProperties: get(defaultPropertiesState),
  canvas: {
    sprites: get(allSpritesState).datas,
  },
}))
