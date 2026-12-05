import type { Store } from 'jotai'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { Scene } from '../model/Scene'
import { SceneMeta } from '../model/SceneMeta'
import { Assets } from '../model/Assets'
import { AssetPath } from '../model/AssetPath'
import { Path } from '../model/Path'
import { DefaultProperties } from '../model/DefaultProperties'
import { AssetsLoader } from './AssetsLoader'
import { CanvasLoader } from './CanvasLoader'
import { decodeImageDimensions, type ImageDecoder } from './ImageDecoder'
import {
  isSceneLoadedState,
  resetSceneEditorAction,
  sceneMetaState,
  sceneState,
} from '../state/SceneState'
import { assetsState, defaultPropertiesState } from '../state/AssetsState'
import { allSpritesState } from '../state/SpritesState'

/**
 * External side effects the load chain needs. Every port is injectable so the
 * whole chain can be exercised in tests with local files and controlled
 * timing instead of the Tauri runtime.
 */
export interface SceneLoadPorts {
  readSceneFile: (filePath: string) => Promise<string>
  loadAssets: (sceneAbsolutePath: string, assetsAbsolutePath: string) => Promise<Assets>
  decodeImage: ImageDecoder
}

export type SceneLoadPortsOverrides = Partial<SceneLoadPorts>

export type SceneLoadOutcome =
  | { status: 'loaded'; filePath: string; scene: Scene; sceneMeta: SceneMeta }
  | { status: 'cancelled' }

/**
 * Thrown internally when a load run discovers that a newer load has started.
 * It is never surfaced to the user as a load error.
 */
export class SceneLoadCancelledError extends Error {
  constructor() {
    super('Scene load was superseded by a newer scene load')
    this.name = 'SceneLoadCancelledError'
  }
}

/**
 * Runs the complete "load scene" chain as one repeatable operation.
 *
 * Guarantees:
 * - At the very start the previous scene's sprite list, selection and copy
 *   cache (plus the rest of the scene-associated state) are reset.
 * - The scene file is read and parsed, its assets are loaded and every sprite
 *   image is decoded with real dimensions written back into the meta.
 * - All resulting state is committed synchronously in one step, and the scene
 *   is only marked as loaded after that commit.
 * - A newer {@link SceneLoadManager.load} call supersedes any in-flight run:
 *   the stale run aborts at its next checkpoint and never writes state, so
 *   old sprites/metadata cannot leak into the new scene and cannot flip the
 *   loaded flag.
 * - On failure the editor stays in the "not loaded" state with an empty
 *   canvas; the error is rethrown for the UI to notify about.
 */
export class SceneLoadManager {
  private generation = 0

  private readonly ports: SceneLoadPorts

  constructor(
    private readonly store: Store,
    ports: SceneLoadPortsOverrides = {},
  ) {
    this.ports = {
      readSceneFile: (filePath) => readTextFile(filePath),
      loadAssets: (sceneAbsolutePath, assetsAbsolutePath) =>
        AssetsLoader.loadAssets(sceneAbsolutePath, assetsAbsolutePath),
      decodeImage: decodeImageDimensions,
      ...ports,
    }
  }

  /**
   * Cancels the currently in-flight load (if any). The next checkpoint of
   * that run will stop it from committing anything.
   */
  cancel(): void {
    this.generation += 1
  }

  /**
   * Loads the scene at `rawFilePath`. Calling this again while a previous
   * load is still running invalidates the previous run.
   */
  async load(rawFilePath: string): Promise<SceneLoadOutcome> {
    const generation = ++this.generation
    const isCurrent = () => this.generation === generation

    try {
      // 1. Clear the previous scene completely before touching the new file:
      //    sprite list, selected ids, copy cache and all scene meta.
      this.store.set(resetSceneEditorAction)

      // 2. Read and parse the scene file.
      const filePath = Path.normalise(rawFilePath)
      const fileContents = await this.ports.readSceneFile(filePath)
      if (!isCurrent()) throw new SceneLoadCancelledError()

      const scene = await Scene.fromFile(fileContents)
      if (!isCurrent()) throw new SceneLoadCancelledError()

      const sceneMeta = SceneMeta.create(filePath)

      // 3. Load the scene's assets (sprite images as data urls).
      let assets: Assets = Assets.default()
      if (scene.assetsRelativePath !== null) {
        const assetsAbsolutePath = AssetPath.toAbsolute(
          sceneMeta.absolutePath,
          scene.assetsRelativePath,
        )
        assets = await this.ports.loadAssets(sceneMeta.absolutePath, assetsAbsolutePath)
        if (!isCurrent()) throw new SceneLoadCancelledError()
      }

      // 4. Build sprite data/meta and wait for EVERY image to decode, with
      //    the real width/height baked into the metas.
      const sprites = await CanvasLoader.loadSprites(scene, assets, this.ports.decodeImage)
      if (!isCurrent()) throw new SceneLoadCancelledError()

      // 5. Commit the whole new scene atomically. Nothing above this point has
      //    mutated the sprite/scene atoms, so the canvas never shows a
      //    half-loaded scene.
      this.store.set(sceneState, scene)
      this.store.set(sceneMetaState, sceneMeta)
      this.store.set(assetsState, assets)

      if (scene.defaultProperties) {
        this.store.set(
          defaultPropertiesState,
          DefaultProperties.fromSceneFile(scene.defaultProperties),
        )
      }

      this.store.set(allSpritesState, sprites)

      // 6. Only now is the scene considered loaded.
      this.store.set(isSceneLoadedState, true)

      return { status: 'loaded', filePath, scene, sceneMeta }
    } catch (error) {
      // A superseded run must stay completely silent: the newer load owns the
      // state now (and has already performed its own reset).
      if (error instanceof SceneLoadCancelledError || !isCurrent()) {
        return { status: 'cancelled' }
      }

      // Real failure: remain in the "not loaded" state. The reset at the start
      // already emptied the canvas and no partial sprites were committed.
      this.store.set(isSceneLoadedState, false)
      throw error
    }
  }
}
