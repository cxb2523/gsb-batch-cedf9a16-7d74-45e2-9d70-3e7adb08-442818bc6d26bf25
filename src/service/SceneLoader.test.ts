import { createStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'
import type { DirEntry } from '@tauri-apps/plugin-fs'

// Route the Tauri fs plugin to the local filesystem so the REAL load chain
// (file reading, recursive asset loading, base64 encoding) runs against the
// self-fabricated scene directory.
const fsMock = vi.hoisted(() => ({
  readTextFile: vi.fn(),
  readDir: vi.fn(),
  readFile: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: fsMock.readTextFile,
  readDir: fsMock.readDir,
  readFile: fsMock.readFile,
}))

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn(), PhysicalSize: vi.fn() }))

// Installs the String.prototype.capitaliseFirstLetter extension used by
// SpriteAsset.create (the app installs it from src/init.ts at startup).
import '../init'

import { Scene } from '../model/Scene'
import { SceneMeta } from '../model/SceneMeta'
import { SpriteData } from '../model/SpriteData'
import { SpriteMeta } from '../model/SpriteMeta'
import { decodeImageDimensions, type ImageDimensions } from '../service/ImageDecoder'
import { SceneLoadManager } from '../service/SceneLoader'
import { isSceneLoadedState, sceneMetaState, sceneState } from '../state/SceneState'
import { allSpritesState, copiedSpritesState, selectedSpriteIdsState } from '../state/SpritesState'
import { createSceneFixture, deferred, type SceneFixture } from '../test/fixtures'

const fixtures: SceneFixture[] = []

const track = (fixture: SceneFixture): SceneFixture => {
  fixtures.push(fixture)
  return fixture
}

/** Fill the store with a realistic "previously open scene" so tests can
 *  prove the load resets and replaces every piece of stale state. */
const seedPreviousScene = (store: ReturnType<typeof createStore>): void => {
  store.set(sceneState, { ...Scene.default(), name: 'Old Scene' })
  store.set(sceneMetaState, SceneMeta.create('/old/location/old-scene.2dtf'))
  store.set(isSceneLoadedState, true)
  store.set(allSpritesState, {
    datas: [{ ...SpriteData.default(), id: 'old-sprite', relativePath: 'old.png' }],
    metas: [{ ...SpriteMeta.default(), id: 'old-sprite', name: 'Old Sprite' }],
  })
  store.set(selectedSpriteIdsState, ['old-sprite'])
  store.set(copiedSpritesState, {
    datas: [{ ...SpriteData.default(), id: 'old-copy' }],
    metas: [{ ...SpriteMeta.default(), id: 'old-copy' }],
  })
}

describe('SceneLoadManager - normal load', () => {
  beforeEach(() => {
    fsMock.readTextFile.mockReset().mockImplementation((path: string) => readFile(path, 'utf8'))
    fsMock.readFile.mockReset().mockImplementation((path: string) => readFile(path))
    fsMock.readDir.mockReset().mockImplementation(async (directory: string) => {
      const entries = await readdir(directory, { withFileTypes: true })
      return entries.map((entry): DirEntry => ({
        name: entry.name,
        isFile: entry.isFile(),
        isDirectory: entry.isDirectory(),
        isSymlink: entry.isSymbolicLink(),
      }))
    })
  })

  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()))
  })

  it('loads a local scene JSON + real PNGs, decodes all images and writes real dimensions before marking loaded', async () => {
    const fixture = track(await createSceneFixture())
    const store = createStore()
    seedPreviousScene(store)
    const manager = new SceneLoadManager(store)

    const outcome = await manager.load(fixture.scenePath)

    expect(outcome.status).toBe('loaded')
    if (outcome.status !== 'loaded') throw new Error('expected the load to succeed')
    expect(outcome.scene.name).toBe('Fixture Scene')
    expect(outcome.filePath).toBe(fixture.scenePath)

    // Scene meta points at the fabricated directory.
    expect(store.get(sceneState).name).toBe('Fixture Scene')
    expect(store.get(sceneMetaState).sceneFileName).toBe('level-1.2dtf')
    expect(store.get(sceneMetaState).absolutePath).toBe(fixture.root)

    // The scene is only marked loaded after the full chain completed.
    expect(store.get(isSceneLoadedState)).toBe(true)

    // Sprite ids/order/paths from the JSON are preserved.
    const sprites = store.get(allSpritesState)
    expect(sprites.datas.map((data) => data.id)).toEqual(['sprite-hero', 'sprite-tile'])
    expect(sprites.datas.map((data) => data.relativePath)).toEqual([
      'assets/hero.png',
      'assets/tile.png',
    ])
    expect(sprites.datas[0].position).toEqual({ x: 120, y: 240, z: 1 })

    // Real decoded dimensions are baked into the metadata (not 100x100).
    expect(sprites.metas.map((meta) => [meta.spriteWidth, meta.spriteHeight])).toEqual([
      [50, 20],
      [10, 10],
    ])
    for (const meta of sprites.metas) {
      expect(meta.spriteWidth).not.toBe(100)
      expect(meta.spriteHeight).not.toBe(100)
      expect(meta.src).toMatch(/^data:image\/png;base64,/)
    }

    // Weight is derived from the real size with the scene's multiplier:
    // hero: (50*1 * 20*1) / 10000 * 100 = 10
    // tile: (10*1 * 10*1) / 10000 * 50 = 0.5
    expect(sprites.datas[0].weight).toBeCloseTo(10)
    expect(sprites.datas[1].weight).toBeCloseTo(0.5)

    // The previous scene's selection and copy cache were cleared at start.
    expect(store.get(selectedSpriteIdsState)).toEqual([])
    expect(store.get(copiedSpritesState)).toEqual({ datas: [], metas: [] })
  })

  it('is repeatable: loading another scene replaces the first one completely, and the first can be loaded again', async () => {
    const sceneA = track(
      await createSceneFixture({
        sceneFileName: 'a.2dtf',
        sceneName: 'Scene A',
        sprites: [{ id: 'a-sprite', file: 'a.png', width: 30, height: 30, multiplier: 100 }],
      }),
    )
    const sceneB = track(
      await createSceneFixture({
        sceneFileName: 'b.2dtf',
        sceneName: 'Scene B',
        sprites: [{ id: 'b-sprite', file: 'b.png', width: 80, height: 40, multiplier: 100 }],
      }),
    )

    const store = createStore()
    const manager = new SceneLoadManager(store)

    const first = await manager.load(sceneA.scenePath)
    expect(first.status).toBe('loaded')
    expect(store.get(sceneState).name).toBe('Scene A')
    expect(store.get(allSpritesState).metas.map((m) => m.spriteWidth)).toEqual([30])

    const second = await manager.load(sceneB.scenePath)
    expect(second.status).toBe('loaded')
    expect(store.get(sceneState).name).toBe('Scene B')
    expect(store.get(sceneMetaState).sceneFileName).toBe('b.2dtf')
    expect(store.get(allSpritesState).datas.map((d) => d.id)).toEqual(['b-sprite'])
    expect(store.get(allSpritesState).metas.map((m) => [m.spriteWidth, m.spriteHeight])).toEqual([
      [80, 40],
    ])
    expect(store.get(isSceneLoadedState)).toBe(true)

    // Re-loading A works and replaces B again.
    const third = await manager.load(sceneA.scenePath)
    expect(third.status).toBe('loaded')
    expect(store.get(sceneState).name).toBe('Scene A')
    expect(store.get(allSpritesState).datas.map((d) => d.id)).toEqual(['a-sprite'])
    expect(store.get(allSpritesState).metas.map((m) => m.spriteHeight)).toEqual([30])
  })
})

describe('SceneLoadManager - load failure', () => {
  beforeEach(() => {
    fsMock.readTextFile.mockReset().mockImplementation((path: string) => readFile(path, 'utf8'))
    fsMock.readFile.mockReset().mockImplementation((path: string) => readFile(path))
    fsMock.readDir.mockReset().mockImplementation(async (directory: string) => {
      const entries = await readdir(directory, { withFileTypes: true })
      return entries.map((entry): DirEntry => ({
        name: entry.name,
        isFile: entry.isFile(),
        isDirectory: entry.isDirectory(),
        isSymlink: entry.isSymbolicLink(),
      }))
    })
  })

  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()))
  })

  it('rejects with a parse error, stays unloaded and shows no half-finished sprites', async () => {
    const fixture = track(
      await createSceneFixture({ sceneContents: JSON.stringify({ name: 'Missing version' }) }),
    )
    const store = createStore()
    seedPreviousScene(store)
    const manager = new SceneLoadManager(store)

    await expect(manager.load(fixture.scenePath)).rejects.toThrow('Scene has no version.')

    expect(store.get(isSceneLoadedState)).toBe(false)
    expect(store.get(sceneState).name).toBe(Scene.default().name)
    expect(store.get(sceneMetaState).hasLoaded).toBe(false)
    expect(store.get(allSpritesState)).toEqual({ datas: [], metas: [] })
    expect(store.get(selectedSpriteIdsState)).toEqual([])
    expect(store.get(copiedSpritesState)).toEqual({ datas: [], metas: [] })
  })

  it('rejects on malformed scene JSON', async () => {
    const fixture = track(await createSceneFixture({ sceneContents: '{ this is not json' }))
    const store = createStore()
    const manager = new SceneLoadManager(store)

    await expect(manager.load(fixture.scenePath)).rejects.toBeInstanceOf(SyntaxError)
    expect(store.get(isSceneLoadedState)).toBe(false)
    expect(store.get(allSpritesState).datas).toEqual([])
  })

  it('rejects when a sprite references an asset that does not exist', async () => {
    const fixture = track(
      await createSceneFixture({
        sprites: [{ id: 'present', file: 'present.png', width: 8, height: 8 }],
        sceneContents: JSON.stringify({
          version: '0.0.1',
          name: 'Missing Asset',
          description: 'fixture',
          assetsRelativePath: 'assets',
          canvas: {
            sprites: [
              {
                id: 'ghost',
                position: { x: 0, y: 0, z: 1 },
                rotation: 0,
                scale: { x: '1.0', y: '1.0', z: '1.0' },
                opacity: 1,
                relativePath: 'assets/missing.png',
                locked: false,
                isStatic: false,
                useSizeForWeight: true,
                sizeToWeightMultiplier: 100,
                weight: 100,
              },
            ],
          },
        }),
      }),
    )
    const store = createStore()
    seedPreviousScene(store)
    const manager = new SceneLoadManager(store)

    await expect(manager.load(fixture.scenePath)).rejects.toThrow(
      'Could not find asset for sprite assets/missing.png',
    )

    expect(store.get(isSceneLoadedState)).toBe(false)
    expect(store.get(allSpritesState)).toEqual({ datas: [], metas: [] })
    expect(store.get(selectedSpriteIdsState)).toEqual([])
  })

  it('rejects when an image fails to decode and commits no sprites', async () => {
    const fixture = track(
      await createSceneFixture({
        sprites: [{ id: 'broken', file: 'broken.png', width: 1, height: 1 }],
        // Overwrite the valid PNG with garbage after the fixture wrote it.
        extraFiles: [{ path: 'assets/broken.png', contents: Buffer.from('not a real png file') }],
      }),
    )
    const store = createStore()
    seedPreviousScene(store)
    const manager = new SceneLoadManager(store)

    await expect(manager.load(fixture.scenePath)).rejects.toBeInstanceOf(Error)

    expect(store.get(isSceneLoadedState)).toBe(false)
    expect(store.get(allSpritesState)).toEqual({ datas: [], metas: [] })
    expect(store.get(selectedSpriteIdsState)).toEqual([])
    expect(store.get(copiedSpritesState)).toEqual({ datas: [], metas: [] })
  })

  it('can load a valid scene again after a failure', async () => {
    const broken = track(
      await createSceneFixture({ sceneFileName: 'broken.2dtf', sceneContents: '{ nope' }),
    )
    const good = track(await createSceneFixture({ sceneFileName: 'good.2dtf' }))
    const store = createStore()
    const manager = new SceneLoadManager(store)

    await expect(manager.load(broken.scenePath)).rejects.toBeInstanceOf(SyntaxError)
    expect(store.get(isSceneLoadedState)).toBe(false)

    const outcome = await manager.load(good.scenePath)
    expect(outcome.status).toBe('loaded')
    expect(store.get(isSceneLoadedState)).toBe(true)
    expect(store.get(sceneState).name).toBe('Fixture Scene')
    expect(store.get(allSpritesState).metas.map((m) => m.spriteWidth)).toEqual([50, 10])
  })
})

describe('SceneLoadManager - consecutive scene switching', () => {
  beforeEach(() => {
    fsMock.readTextFile.mockReset().mockImplementation((path: string) => readFile(path, 'utf8'))
    fsMock.readFile.mockReset().mockImplementation((path: string) => readFile(path))
    fsMock.readDir.mockReset().mockImplementation(async (directory: string) => {
      const entries = await readdir(directory, { withFileTypes: true })
      return entries.map((entry): DirEntry => ({
        name: entry.name,
        isFile: entry.isFile(),
        isDirectory: entry.isDirectory(),
        isSymlink: entry.isSymbolicLink(),
      }))
    })
  })

  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()))
  })

  it('voids the older load when a second scene is selected while images are decoding', async () => {
    const sceneA = track(
      await createSceneFixture({
        sceneFileName: 'a.2dtf',
        sceneName: 'Scene A (slow decode)',
        sprites: [{ id: 'a-hero', file: 'a-hero.png', width: 11, height: 7, multiplier: 100 }],
      }),
    )
    const sceneB = track(
      await createSceneFixture({
        sceneFileName: 'b.2dtf',
        sceneName: 'Scene B (fast)',
        sprites: [{ id: 'b-hero', file: 'b-hero.png', width: 40, height: 20, multiplier: 100 }],
      }),
    )

    const store = createStore()
    const aDecodeGate = deferred<ImageDimensions>()
    const aEnteredDecode = deferred<void>()

    // Scene A's image decode is parked on a controlled gate; every other
    // image (scene B) uses the real decoder.
    const decodeImage = vi.fn(async (src: string): Promise<ImageDimensions> => {
      if (src === sceneA.sprites[0].src) {
        aEnteredDecode.resolve()
        return aDecodeGate.promise
      }
      return decodeImageDimensions(src)
    })

    const manager = new SceneLoadManager(store, { decodeImage })

    // Start loading A and wait until it is inside the decoding phase.
    const loadA = manager.load(sceneA.scenePath)
    await aEnteredDecode.promise

    // User picks another scene while A is still decoding.
    const loadB = manager.load(sceneB.scenePath)
    const outcomeB = await loadB
    expect(outcomeB.status).toBe('loaded')

    // B is fully committed with its real dimensions and loaded flag.
    expect(store.get(sceneState).name).toBe('Scene B (fast)')
    expect(store.get(sceneMetaState).sceneFileName).toBe('b.2dtf')
    expect(store.get(isSceneLoadedState)).toBe(true)
    expect(store.get(allSpritesState).datas.map((data) => data.id)).toEqual(['b-hero'])
    expect(
      store.get(allSpritesState).metas.map((meta) => [meta.spriteWidth, meta.spriteHeight]),
    ).toEqual([[40, 20]])

    // Now let A's decode finish (late) and await its run.
    aDecodeGate.resolve({ width: 11, height: 7 })
    const outcomeA = await loadA

    // The stale run is reported cancelled and must not have written anything.
    expect(outcomeA.status).toBe('cancelled')
    expect(decodeImage).toHaveBeenCalledWith(sceneA.sprites[0].src)

    // The store still contains exactly scene B - no old sprites/metadata,
    // and the loaded flag was not touched by the voided run.
    expect(store.get(sceneState).name).toBe('Scene B (fast)')
    expect(store.get(sceneMetaState).sceneFileName).toBe('b.2dtf')
    expect(store.get(sceneMetaState).absolutePath).toBe(sceneB.root)
    expect(store.get(isSceneLoadedState)).toBe(true)
    const finalSprites = store.get(allSpritesState)
    expect(finalSprites.datas.map((data) => data.id)).toEqual(['b-hero'])
    expect(finalSprites.metas.map((meta) => [meta.spriteWidth, meta.spriteHeight])).toEqual([
      [40, 20],
    ])
    expect(store.get(selectedSpriteIdsState)).toEqual([])
    expect(store.get(copiedSpritesState)).toEqual({ datas: [], metas: [] })
  })

  it('does not let a superseded run flip the loaded flag back to false when it fails late', async () => {
    const sceneA = track(
      await createSceneFixture({
        sceneFileName: 'a.2dtf',
        sceneName: 'Scene A',
        sprites: [{ id: 'a-hero', file: 'a-hero.png', width: 11, height: 7 }],
      }),
    )
    const sceneB = track(
      await createSceneFixture({
        sceneFileName: 'b.2dtf',
        sceneName: 'Scene B',
        sprites: [{ id: 'b-hero', file: 'b-hero.png', width: 40, height: 20 }],
      }),
    )

    const store = createStore()
    const aDecodeGate = deferred<ImageDimensions>()
    const aEnteredDecode = deferred<void>()

    const decodeImage = vi.fn(async (src: string): Promise<ImageDimensions> => {
      if (src === sceneA.sprites[0].src) {
        aEnteredDecode.resolve()
        // A's decode ultimately fails after B has taken over.
        await aDecodeGate.promise
        throw new Error('late decode failure for A')
      }
      return decodeImageDimensions(src)
    })

    const manager = new SceneLoadManager(store, { decodeImage })

    const loadA = manager.load(sceneA.scenePath)
    await aEnteredDecode.promise

    const loadB = manager.load(sceneB.scenePath)
    await expect(loadB).resolves.toMatchObject({ status: 'loaded' })

    // A fails late; because it is superseded the failure is swallowed as
    // 'cancelled' and must not reset B's loaded state.
    aDecodeGate.resolve({ width: 1, height: 1 })
    await expect(loadA).resolves.toEqual({ status: 'cancelled' })

    expect(store.get(isSceneLoadedState)).toBe(true)
    expect(store.get(sceneState).name).toBe('Scene B')
    expect(store.get(allSpritesState).datas.map((data) => data.id)).toEqual(['b-hero'])
  })
})
