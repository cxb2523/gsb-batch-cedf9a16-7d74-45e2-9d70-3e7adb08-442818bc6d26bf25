import { Scene } from '../model/Scene'
import { Assets } from '../model/Assets'
import { SpriteMeta } from '../model/SpriteMeta'
import { SpriteData } from '../model/SpriteData'
import { calculateSpriteWeight } from '../model/SpriteWeight'
import { decodeImageDimensions, type ImageDecoder } from './ImageDecoder'

export class CanvasLoader {
  /**
   * Builds the sprite data/meta collections for a loaded scene.
   *
   * Every referenced image is decoded (concurrently) and the real intrinsic
   * width/height are written back into the sprite meta before the result is
   * returned. The caller must only commit these sprites (and mark the scene
   * as loaded) after this promise resolves, otherwise the editor would fall
   * back to the 100x100 default size for dimensions, weight and drag offsets.
   *
   * @throws when an asset is missing or any image fails to decode.
   */
  static async loadSprites(
    scene: Scene,
    assets: Assets,
    decode: ImageDecoder = decodeImageDimensions,
  ): Promise<Sprites> {
    const entries = scene.canvas.sprites.map((sprite) => {
      const asset = assets.sprites.find((asset) => asset.id === sprite.relativePath)

      if (!asset) {
        throw new Error(`Could not find asset for sprite ${sprite.relativePath}`)
      }

      return { sprite, asset }
    })

    const datas: SpriteData[] = entries.map(({ sprite }) => SpriteData.fromSceneFile(sprite))

    // Wait for ALL images to finish decoding before building the metas.
    const dimensions = await Promise.all(entries.map(({ asset }) => decode(asset.src)))

    const metas: SpriteMeta[] = entries.map(({ asset }, index) => {
      const spriteData = datas[index]
      const { width, height } = dimensions[index]

      const meta = SpriteMeta.fromSpriteAndAsset(spriteData, asset)
      meta.spriteWidth = width
      meta.spriteHeight = height

      // Correct any weight that was persisted (or defaulted) using the
      // 100x100 fallback once the real size is known.
      if (spriteData.useSizeForWeight) {
        spriteData.weight = calculateSpriteWeight(
          width,
          height,
          spriteData.scale,
          spriteData.sizeToWeightMultiplier,
        )
      }

      return meta
    })

    return { datas, metas }
  }
}
