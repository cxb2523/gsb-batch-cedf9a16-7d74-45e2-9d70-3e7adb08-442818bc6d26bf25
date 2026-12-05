import { describe, expect, it, vi } from 'vitest'

import { Assets } from '../model/Assets'
import { Scene } from '../model/Scene'
import { SpriteData } from '../model/SpriteData'
import { SpriteMeta } from '../model/SpriteMeta'
import { CanvasLoader } from './CanvasLoader'
import type { ImageDimensions } from './ImageDecoder'

const makeScene = (relativePaths: string[]): Scene =>
  ({
    ...Scene.default(),
    name: 'Decode Test',
    assetsRelativePath: 'assets',
    canvas: {
      sprites: relativePaths.map((relativePath, index) => ({
        ...SpriteData.default(),
        id: `sprite-${index}`,
        relativePath,
        sizeToWeightMultiplier: 100,
      })),
    },
  }) as Scene

const makeAssets = (): Assets =>
  ({
    ...Assets.default(),
    areSpritesLoaded: true,
    sprites: [
      { id: 'assets/a.png', name: 'A', relativePath: 'assets/a.png', src: 'data:a' },
      { id: 'assets/b.png', name: 'B', relativePath: 'assets/b.png', src: 'data:b' },
    ],
  }) as Assets

describe('CanvasLoader.loadSprites', () => {
  it('waits for every image to decode and writes the real dimensions into the metas', async () => {
    const dimensionsBySrc = new Map<string, ImageDimensions>([
      ['data:a', { width: 64, height: 32 }],
      ['data:b', { width: 12, height: 8 }],
    ])
    const decode = vi.fn(async (src: string) => dimensionsBySrc.get(src)!)

    const result = await CanvasLoader.loadSprites(
      makeScene(['assets/a.png', 'assets/b.png']),
      makeAssets(),
      decode,
    )

    expect(decode).toHaveBeenCalledTimes(2)
    expect(decode).toHaveBeenCalledWith('data:a')
    expect(decode).toHaveBeenCalledWith('data:b')

    expect(result.datas.map((data) => data.id)).toEqual(['sprite-0', 'sprite-1'])
    expect(result.metas.map((meta) => [meta.spriteWidth, meta.spriteHeight])).toEqual([
      [64, 32],
      [12, 8],
    ])
    expect(result.metas.map((meta) => meta.id)).toEqual(['sprite-0', 'sprite-1'])
    expect(result.metas[0]).toMatchObject({ assetId: 'assets/a.png', src: 'data:a' })

    // Weight uses the decoded size: (64*32/10000)*100 = 20.48
    expect(result.datas[0].weight).toBeCloseTo(20.48)
    // (12*8/10000)*100 = 0.96
    expect(result.datas[1].weight).toBeCloseTo(0.96)
  })

  it('resolves all decodes concurrently before returning', async () => {
    const order: string[] = []
    const decode = vi.fn(async (src: string) => {
      order.push(`start:${src}`)
      // Let both decodes start before either resolves.
      await Promise.resolve()
      order.push(`end:${src}`)
      return { width: 4, height: 4 }
    })

    await CanvasLoader.loadSprites(
      makeScene(['assets/a.png', 'assets/b.png']),
      makeAssets(),
      decode,
    )

    expect(order).toEqual(['start:data:a', 'start:data:b', 'end:data:a', 'end:data:b'])
  })

  it('rejects when any image fails to decode instead of returning 100x100 metas', async () => {
    const decode = vi.fn(async (src: string) => {
      if (src === 'data:b') throw new Error('decode boom')
      return { width: 4, height: 4 }
    })

    await expect(
      CanvasLoader.loadSprites(makeScene(['assets/a.png', 'assets/b.png']), makeAssets(), decode),
    ).rejects.toThrow('decode boom')
  })

  it('throws when a scene sprite has no matching asset', async () => {
    const decode = vi.fn(async () => ({ width: 1, height: 1 }))

    await expect(
      CanvasLoader.loadSprites(makeScene(['assets/missing.png']), makeAssets(), decode),
    ).rejects.toThrow('Could not find asset for sprite assets/missing.png')

    // No image decoding is attempted for an unresolved asset.
    expect(decode).not.toHaveBeenCalled()
  })

  it('leaves the default 100x100 meta untouched for callers that do not decode', async () => {
    // The default decoder is DOM-based and covered by SceneLoader tests; here
    // we only verify the meta factory defaults remain the fallback shape.
    const meta = SpriteMeta.fromSpriteAndAsset(SpriteData.default(), makeAssets().sprites[0])
    expect(meta.spriteWidth).toBe(100)
    expect(meta.spriteHeight).toBe(100)
  })
})
