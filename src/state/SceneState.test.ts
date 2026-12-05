import { createStore } from 'jotai'
import { describe, expect, it } from 'vitest'

import { DefaultProperties } from '../model/DefaultProperties'
import { Scene } from '../model/Scene'
import { SceneMeta } from '../model/SceneMeta'
import { SpriteData } from '../model/SpriteData'
import { SpriteMeta } from '../model/SpriteMeta'
import { assetsState, defaultPropertiesState } from './AssetsState'
import {
  isSceneLoadedState,
  isSceneOpenState,
  resetSceneEditorAction,
  sceneAbsoluteFilePath,
  sceneAbsolutePathSelector,
  sceneFileDataSelector,
  sceneMetaState,
  sceneNameSelector,
  sceneState,
} from './SceneState'
import { allSpritesState, copiedSpritesState, selectedSpriteIdsState } from './SpritesState'

describe('scene meta selectors', () => {
  it('derive the directory and full file path from the scene meta', () => {
    const store = createStore()

    store.set(sceneMetaState, SceneMeta.create('/maps/level-1.scene'))

    expect(store.get(sceneAbsolutePathSelector)).toBe('/maps')
    expect(store.get(sceneAbsoluteFilePath)).toBe('/maps/level-1.scene')
  })
})

describe('isSceneLoadedState', () => {
  it('is false by default', () => {
    expect(createStore().get(isSceneLoadedState)).toBe(false)
  })

  it('writes the loaded flag without touching the rest of the meta', () => {
    const store = createStore()
    store.set(sceneMetaState, SceneMeta.create('/maps/level-1.scene'))

    store.set(isSceneLoadedState, true)

    expect(store.get(isSceneLoadedState)).toBe(true)
    expect(store.get(sceneMetaState)).toEqual({
      ...SceneMeta.create('/maps/level-1.scene'),
      hasLoaded: true,
    })
  })
})

describe('isSceneOpenState', () => {
  it('is false for the default scene', () => {
    expect(createStore().get(isSceneOpenState)).toBe(false)
  })

  it('is true once a named scene is set', () => {
    const store = createStore()

    store.set(sceneState, { ...Scene.default(), name: 'Level 1' })

    expect(store.get(isSceneOpenState)).toBe(true)
    expect(store.get(sceneNameSelector)).toBe('Level 1')
  })
})

describe('sceneFileDataSelector', () => {
  it('combines the scene, default properties and sprite data', () => {
    const store = createStore()
    const scene = { ...Scene.default(), name: 'Level 1' }
    const defaults = { ...DefaultProperties.default(), opacity: 0.5 }
    const data = { ...SpriteData.default(), id: 'a' }
    store.set(sceneState, scene)
    store.set(defaultPropertiesState, defaults)
    store.set(allSpritesState, { datas: [data], metas: [{ ...SpriteMeta.default(), id: 'a' }] })

    expect(store.get(sceneFileDataSelector)).toEqual({
      ...scene,
      defaultProperties: defaults,
      canvas: { sprites: [data] },
    })
  })
})

describe('resetSceneEditorAction', () => {
  it('clears scene, meta, assets, sprites, selection, copy cache and defaults', () => {
    const store = createStore()

    // Simulate a fully loaded previous scene with stale auxiliary state.
    store.set(sceneState, { ...Scene.default(), name: 'Old Scene' })
    store.set(sceneMetaState, SceneMeta.create('/maps/old.2dtf'))
    store.set(isSceneLoadedState, true)
    store.set(assetsState, {
      spritesPath: '/maps/assets',
      areSpritesLoaded: true,
      sprites: [{ id: 'old.png', name: 'Old', relativePath: 'old.png', src: 'data:' }],
    })
    store.set(allSpritesState, {
      datas: [{ ...SpriteData.default(), id: 'old-sprite' }],
      metas: [{ ...SpriteMeta.default(), id: 'old-sprite' }],
    })
    store.set(selectedSpriteIdsState, ['old-sprite'])
    store.set(copiedSpritesState, {
      datas: [{ ...SpriteData.default(), id: 'old-copy' }],
      metas: [{ ...SpriteMeta.default(), id: 'old-copy' }],
    })
    store.set(defaultPropertiesState, { ...DefaultProperties.default(), opacity: 0.25 })

    store.set(resetSceneEditorAction)

    expect(store.get(isSceneLoadedState)).toBe(false)
    expect(store.get(sceneState)).toEqual(Scene.default())
    expect(store.get(sceneMetaState)).toEqual(SceneMeta.default())
    expect(store.get(assetsState)).toEqual({
      spritesPath: '',
      areSpritesLoaded: false,
      sprites: [],
    })
    expect(store.get(allSpritesState)).toEqual({ datas: [], metas: [] })
    expect(store.get(selectedSpriteIdsState)).toEqual([])
    expect(store.get(copiedSpritesState)).toEqual({ datas: [], metas: [] })
    expect(store.get(defaultPropertiesState)).toEqual(DefaultProperties.default())
  })
})
