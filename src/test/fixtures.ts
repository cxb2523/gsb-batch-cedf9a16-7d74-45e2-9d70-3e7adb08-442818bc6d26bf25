import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'

/**
 * Minimal deferred promise with externally controllable resolve/reject.
 * Used to hold a load chain at a specific checkpoint in race tests.
 */
export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

export const deferred = <T>(): Deferred<T> => {
  let resolve!: Deferred<T>['resolve']
  let reject!: Deferred<T>['reject']
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Encode a valid, uncompressed-color-type PNG with the given intrinsic
 * dimensions. The produced bytes are real image data that happy-dom's Image
 * decoder (and any browser) can decode and report naturalWidth/Height for.
 */
export const createPngBuffer = (
  width: number,
  height: number,
  rgb: [number, number, number] = [255, 0, 0],
): Buffer => {
  const crc32 = (buf: Buffer): number => {
    let c = ~0
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i]
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
    }
    return ~c >>> 0
  }

  const chunk = (type: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length, 0)
    const typeBuffer = Buffer.from(type, 'ascii')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
    return Buffer.concat([length, typeBuffer, data, crc])
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: truecolor RGB

  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1)
    raw[rowStart] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const pixelStart = rowStart + 1 + x * 3
      raw[pixelStart] = rgb[0]
      raw[pixelStart + 1] = rgb[1]
      raw[pixelStart + 2] = rgb[2]
    }
  }

  const idat = zlib.deflateSync(raw)

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export interface FixtureSpriteSpec {
  id: string
  /** File name inside the assets directory, e.g. `hero.png`. */
  file: string
  width: number
  height: number
  position?: { x: number; y: number; z?: number }
  scale?: { x: string; y: string }
  multiplier?: number
  useSizeForWeight?: boolean
}

export interface FixtureSprite {
  id: string
  file: string
  /** Absolute (forward-slash) path of the written image file. */
  assetPath: string
  /** Data url identical to what Assets.loadSprites produces for the file. */
  src: string
  width: number
  height: number
}

export interface SceneFixtureOptions {
  sceneFileName?: string
  sceneName?: string
  version?: string
  /** Relative assets directory as written into the scene JSON. */
  assetsRelativePath?: string | null
  sprites?: FixtureSpriteSpec[]
  /** Raw scene file contents (overrides the generated JSON, e.g. corrupt). */
  sceneContents?: string
  /** Extra files written under the fixture root, e.g. broken images. */
  extraFiles?: Array<{ path: string; contents: Buffer | string }>
}

export interface SceneFixture {
  /** Temp directory with forward slashes. */
  root: string
  /** Absolute (forward-slash) path of the scene file. */
  scenePath: string
  assetsDir: string
  sprites: FixtureSprite[]
  cleanup: () => Promise<void>
}

const defaultSpriteSpecs: FixtureSpriteSpec[] = [
  {
    id: 'sprite-hero',
    file: 'hero.png',
    width: 50,
    height: 20,
    position: { x: 120, y: 240, z: 1 },
    multiplier: 100,
  },
  {
    id: 'sprite-tile',
    file: 'tile.png',
    width: 10,
    height: 10,
    position: { x: 0, y: 0, z: 2 },
    multiplier: 50,
  },
]

/**
 * Creates a self-contained local scene: a temp directory containing a
 * `<name>.2dtf` scene JSON and real PNG images under `assets/`.
 * Everything the load chain reads is produced locally by the test.
 */
export const createSceneFixture = async (
  options: SceneFixtureOptions = {},
): Promise<SceneFixture> => {
  const root = (await mkdtemp(join(tmpdir(), 'map-editor-scene-'))).replace(/\\/g, '/')
  const sceneFileName = options.sceneFileName ?? 'level-1.2dtf'
  const assetsRelativePath =
    options.assetsRelativePath === undefined ? 'assets' : options.assetsRelativePath
  const assetsDir = `${root}/${assetsRelativePath ?? 'assets'}`

  if (assetsRelativePath !== null) {
    await mkdir(assetsDir, { recursive: true })
  }

  const specs = options.sprites ?? defaultSpriteSpecs

  const sprites: FixtureSprite[] = await Promise.all(
    specs.map(async (spec) => {
      const assetPath = `${assetsDir}/${spec.file}`
      const png = createPngBuffer(spec.width, spec.height)
      await writeFile(assetPath, png)
      return {
        id: spec.id,
        file: spec.file,
        assetPath,
        src: `data:image/png;base64,${png.toString('base64')}`,
        width: spec.width,
        height: spec.height,
      }
    }),
  )

  const sceneJson =
    options.sceneContents ??
    JSON.stringify(
      {
        version: options.version ?? '0.0.1',
        name: options.sceneName ?? 'Fixture Scene',
        description: 'Locally fabricated scene used by load-chain tests',
        assetsRelativePath,
        canvas: {
          sprites: specs.map((spec) => ({
            id: spec.id,
            position: {
              x: spec.position?.x ?? 0,
              y: spec.position?.y ?? 0,
              z: spec.position?.z ?? 1,
            },
            rotation: 0,
            scale: spec.scale ?? { x: '1.0', y: '1.0', z: '1.0' },
            opacity: 1,
            relativePath: `${assetsRelativePath}/${spec.file}`,
            locked: false,
            isStatic: false,
            useSizeForWeight: spec.useSizeForWeight ?? true,
            sizeToWeightMultiplier: spec.multiplier ?? 100,
            weight: 100,
          })),
        },
      },
      null,
      2,
    )

  const scenePath = `${root}/${sceneFileName}`
  await writeFile(scenePath, sceneJson, 'utf8')

  for (const extra of options.extraFiles ?? []) {
    const fullPath = `${root}/${extra.path}`
    await mkdir(join(fullPath, '..'), { recursive: true })
    await writeFile(fullPath, extra.contents)
  }

  return {
    root,
    scenePath,
    assetsDir,
    sprites,
    cleanup: () => rm(root, { recursive: true, force: true }),
  }
}
