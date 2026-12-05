import type { BrushDab, BrushPreset, CompositeMode, DirtyRect, StrokePatch, SurfaceBackend } from '../src'
import { describe, expect, it } from 'vitest'
import { clampToSize, Document, fromCircle, isEmpty, PainterController, union } from '../src'

/**
 * A minimal in-memory surface with one opaque byte per pixel per layer.
 *
 * It records the dabs the controller hands it, keeps per-layer pixel buffers so
 * a stroke on one layer can never touch another, and returns a region patch on
 * `endStroke` whose before/after buffers `applyPatch` restores.
 */
class RecordingSurface implements SurfaceBackend {
  readonly width: number
  readonly height: number
  readonly pixels = new Map<string, Uint8Array>()
  readonly dabLog: { layerId: string, dab: BrushDab, mode: CompositeMode }[] = []

  private strokeLayerId: string | null = null
  private dirty: DirtyRect = { x: 0, y: 0, width: 0, height: 0 }
  private beforeSnapshot: Uint8Array | null = null

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }

  createLayer(id: string): void {
    this.pixels.set(id, new Uint8Array(this.width * this.height))
  }

  removeLayer(id: string): void {
    this.pixels.delete(id)
  }

  beginStroke(layerId: string): void {
    this.strokeLayerId = layerId
    this.dirty = { x: 0, y: 0, width: 0, height: 0 }
    this.beforeSnapshot = (this.pixels.get(layerId) ?? new Uint8Array(this.width * this.height)).slice()
  }

  paintDab(layerId: string, dab: BrushDab, mode: CompositeMode): DirtyRect {
    this.dabLog.push({ layerId, dab, mode })
    const buffer = this.pixels.get(layerId)
    if (!buffer)
      return { x: 0, y: 0, width: 0, height: 0 }

    const rect = clampToSize(fromCircle(dab.x, dab.y, dab.radius), this.width, this.height)
    if (isEmpty(rect))
      return rect

    // Fill the dab footprint with opaque ink (mode-independent for the test).
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      for (let x = rect.x; x < rect.x + rect.width; x++)
        buffer[y * this.width + x] = 1
    }
    this.dirty = union(this.dirty, rect)
    return rect
  }

  endStroke(layerId: string): StrokePatch {
    const snapshot = this.beforeSnapshot
    this.strokeLayerId = null
    this.beforeSnapshot = null
    const rect = this.dirty
    this.dirty = { x: 0, y: 0, width: 0, height: 0 }

    if (!snapshot || isEmpty(rect) || !this.pixels.has(layerId)) {
      return {
        layerId,
        rect: { x: 0, y: 0, width: 0, height: 0 },
        before: new Uint8Array(),
        after: new Uint8Array(),
      }
    }

    return {
      layerId,
      rect,
      before: this.readRegion(snapshot, rect),
      after: this.readRegion(this.pixels.get(layerId)!, rect),
    }
  }

  applyPatch(patch: StrokePatch, dir: 'undo' | 'redo'): void {
    const buffer = this.pixels.get(patch.layerId)
    const data = dir === 'undo' ? patch.before : patch.after
    if (!buffer || isEmpty(patch.rect) || !(data instanceof Uint8Array))
      return

    const { x, y, width, height } = patch.rect
    for (let row = 0; row < height; row++)
      buffer.set(data.subarray(row * width, (row + 1) * width), (y + row) * this.width + x)
  }

  getDisplayHandle(id: string): unknown {
    return id
  }

  destroy(): void {
    this.pixels.clear()
  }

  /** Snapshot of one layer's pixels (test helper). */
  layerPixels(layerId: string): Uint8Array {
    const buffer = this.pixels.get(layerId)
    if (!buffer)
      throw new Error(`missing layer pixels: ${layerId}`)
    return buffer
  }

  clearDabLog(): void {
    this.dabLog.length = 0
  }

  private readRegion(buffer: Uint8Array, rect: DirtyRect): Uint8Array {
    const out = new Uint8Array(rect.width * rect.height)
    for (let row = 0; row < rect.height; row++)
      out.set(buffer.subarray((rect.y + row) * this.width + rect.x, (rect.y + row) * this.width + rect.x + rect.width), row * rect.width)
    return out
  }
}

function preset(overrides: Partial<BrushPreset> & Pick<BrushPreset, 'id' | 'name'>): BrushPreset {
  return {
    engine: 'simple',
    tipId: 'round-hard',
    size: 10,
    opacity: 1,
    spacing: 0.22,
    hardness: 0,
    minSizeRatio: 1,
    maxSizeRatio: 1,
    minOpacity: 1,
    maxOpacity: 1,
    // Disable taper so every dab radius is exactly size / 2.
    taperIn: 0,
    taperOut: 0,
    ...overrides,
  }
}

const PEN = preset({ id: 'pen', name: 'Pen' })
const WIDE = preset({
  id: 'wide',
  name: 'Wide',
  size: 30,
  opacity: 0.5,
  spacing: 0.3,
})

interface Fixture {
  controller: PainterController
  surface: RecordingSurface
  document: Document
}

function fixture(options: { presets?: BrushPreset[], layers?: string[], width?: number, height?: number } = {}): Fixture {
  const width = options.width ?? 64
  const height = options.height ?? 64
  const document = new Document({ width, height })
  const surface = new RecordingSurface(width, height)

  const layers = options.layers ?? ['layer-a', 'layer-b']
  for (const id of layers) {
    document.addLayer({ id, label: id })
    surface.createLayer(id)
  }
  // `addLayer` activates the last layer; make the first one active explicitly
  // so layer-ownership tests have a deterministic starting target.
  document.setActive(layers[0]!)

  const controller = new PainterController({
    document,
    surface,
    brushPresets: options.presets ?? [PEN, WIDE],
  })

  return { controller, surface, document }
}

/** Paint one straight stroke and return its commit patch. */
function stroke(
  controller: PainterController,
  points: { x: number, y: number, pressure?: number, time?: number }[],
): StrokePatch | null {
  if (!controller.beginStroke())
    throw new Error('beginStroke failed')
  points.forEach((point, index) => {
    controller.addStrokePoint({
      x: point.x,
      y: point.y,
      pressure: point.pressure ?? 1,
      time: point.time ?? index * 10,
      hasPressure: true,
    })
  })
  return controller.endStroke()
}

describe('painterController stroke pipeline', () => {
  it('paints a default-preset stroke whose dabs match the controller brush state', () => {
    const { controller, surface, document } = fixture()
    const layerId = document.activeLayerId!

    surface.clearDabLog()
    const patch = stroke(controller, [{ x: 20, y: 20 }])

    expect(controller.getState().brush).toMatchObject({ presetId: 'pen', size: 10, opacity: 1 })
    expect(patch?.layerId).toBe(layerId)
    expect(patch && isEmpty(patch.rect)).toBe(false)

    const dabs = surface.dabLog.map(entry => entry.dab)
    // Exactly one start dab (single point stroke) with radius = size / 2.
    expect(dabs).toHaveLength(2) // start dab + end dab
    for (const dab of dabs) {
      expect(dab.radius).toBeCloseTo(5)
      expect(dab.opacity).toBeCloseTo(1)
      expect(dab.color).toEqual({ r: 0, g: 0, b: 0, a: 1 })
    }

    // The patch's dirty rect fully covers both dab footprints.
    const expected = union(fromCircle(20, 20, 5), fromCircle(20, 20, 5))
    expect(patch!.rect).toEqual(expected)

    const before = surface.layerPixels(layerId).slice()
    controller.undoStroke()
    expect(surface.layerPixels(layerId)).toEqual(new Uint8Array(surface.width * surface.height))
    controller.redoStroke()
    expect(surface.layerPixels(layerId)).toEqual(before)
  })

  it('uses the new preset parameters for the first stroke after a preset switch', () => {
    const { controller, surface, document } = fixture()
    const layerId = document.activeLayerId!

    surface.clearDabLog()
    stroke(controller, [{ x: 15, y: 15 }])
    const firstStrokeDabs = surface.dabLog.map(entry => entry.dab)
    expect(firstStrokeDabs[0]!.radius).toBeCloseTo(5)
    expect(firstStrokeDabs[0]!.opacity).toBeCloseTo(1)

    controller.brush.setPreset('wide')
    expect(controller.getState().brush).toMatchObject({ presetId: 'wide', size: 30, opacity: 0.5 })

    surface.clearDabLog()
    const secondPatch = stroke(controller, [{ x: 40, y: 40 }])
    const secondDabs = surface.dabLog.map(entry => entry.dab)
    // The rebuilt engine must use the new preset's size (radius 15) and
    // opacity (0.5) instead of the previous stroke's values.
    for (const dab of secondDabs) {
      expect(dab.radius).toBeCloseTo(15)
      expect(dab.opacity).toBeCloseTo(0.5)
    }
    expect(secondPatch?.layerId).toBe(layerId)
    expect(secondPatch && isEmpty(secondPatch.rect)).toBe(false)
  })

  it('inherits current brush parameters when creating a custom preset and paints with it', () => {
    const { controller, surface } = fixture()

    controller.brush.setSize(24)
    controller.brush.setOpacity(0.4)
    controller.brush.setSpacing(0.35)

    const custom = controller.brush.createCustomPreset({ name: 'My Brush', select: true })
    expect(custom).toMatchObject({
      id: 'custom-my-brush',
      custom: true,
      size: 24,
      opacity: 0.4,
      spacing: 0.35,
    })
    expect(controller.getState().brush.presetId).toBe(custom.id)
    expect(controller.getState().brush.size).toBe(24)

    surface.clearDabLog()
    const patch = stroke(controller, [{ x: 32, y: 32 }])
    const dabs = surface.dabLog.map(entry => entry.dab)
    for (const dab of dabs) {
      expect(dab.radius).toBeCloseTo(12)
      expect(dab.opacity).toBeCloseTo(0.4)
    }
    expect(patch && isEmpty(patch.rect)).toBe(false)
  })

  it('falls back to the default preset and syncs the engine after removing the active custom preset', () => {
    const { controller, surface } = fixture()

    controller.brush.setSize(24)
    controller.brush.setOpacity(0.4)
    const custom = controller.brush.createCustomPreset({ name: 'Temp', select: true })
    expect(controller.getState().brush.presetId).toBe(custom.id)

    expect(controller.brush.removePreset(custom.id)).toBe(true)
    expect(controller.getState().brush).toMatchObject({ presetId: 'pen', size: 10, opacity: 1 })
    expect(controller.brush.listPresets().some(item => item.id === custom.id)).toBe(false)

    // The engine rebuilt from the fallback preset paints with pen parameters.
    surface.clearDabLog()
    const patch = stroke(controller, [{ x: 10, y: 10 }])
    const dabs = surface.dabLog.map(entry => entry.dab)
    for (const dab of dabs) {
      expect(dab.radius).toBeCloseTo(5)
      expect(dab.opacity).toBeCloseTo(1)
    }
    expect(patch && isEmpty(patch.rect)).toBe(false)
  })

  it('refuses to remove the last remaining preset and leaves the brush untouched', () => {
    const { controller, surface } = fixture({ presets: [preset({ id: 'solo', name: 'Solo', size: 12 })] })

    expect(controller.brush.removePreset('solo')).toBe(false)
    expect(controller.getState().brush.presetId).toBe('solo')
    expect(controller.brush.listPresets()).toHaveLength(1)

    surface.clearDabLog()
    stroke(controller, [{ x: 10, y: 10 }])
    expect(surface.dabLog[0]!.dab.radius).toBeCloseTo(6)
  })
})

describe('painterController stroke layer ownership', () => {
  it('records committed patches on their own layer and leaves earlier patches intact', () => {
    const { controller, document } = fixture()
    const layerA = 'layer-a'
    const layerB = 'layer-b'

    const patchA = stroke(controller, [{ x: 10, y: 10 }])
    expect(patchA?.layerId).toBe(layerA)

    controller.layer.setActive(layerB)
    const patchB = stroke(controller, [{ x: 30, y: 30 }])
    expect(patchB?.layerId).toBe(layerB)

    // Both committed patches stay recorded and usable.
    expect(controller.getState().history.canUndo).toBe(true)
    controller.undoStroke()
    controller.undoStroke()
    expect(controller.getState().history.canRedo).toBe(true)
    expect(document.getLayer(layerA)?.id).toBe(layerA)
    // The earlier patch's ownership is unchanged.
    expect(patchA?.layerId).toBe(layerA)
  })

  it('rebinds an uncommitted stroke on a mid-stroke layer switch and never patches the old layer', () => {
    const { controller, surface } = fixture()
    const layerA = 'layer-a'
    const layerB = 'layer-b'
    const blankA = surface.layerPixels(layerA).slice()
    const blankB = surface.layerPixels(layerB).slice()

    expect(controller.beginStroke()).toBe(true)
    expect(controller.getActiveStroke()?.layerId).toBe(layerA)
    controller.addStrokePoint({ x: 10, y: 10, pressure: 1, time: 0, hasPressure: true })
    expect(surface.layerPixels(layerA).some(value => value !== 0)).toBe(true)

    // Switch layers mid-stroke: the partial pixels on A are reverted, the
    // stroke continues, and its eventual patch belongs to B.
    controller.layer.setActive(layerB)
    expect(controller.getActiveStroke()?.layerId).toBe(layerB)
    expect(surface.layerPixels(layerA)).toEqual(blankA)
    expect(controller.getState().history.canUndo).toBe(false)

    controller.addStrokePoint({ x: 30, y: 30, pressure: 1, time: 1, hasPressure: true })
    const patch = controller.endStroke()
    expect(patch?.layerId).toBe(layerB)
    expect(patch && isEmpty(patch.rect)).toBe(false)

    // Old layer stays blank across the whole stroke; new layer holds the ink.
    expect(surface.layerPixels(layerA)).toEqual(blankA)
    expect(surface.layerPixels(layerB).slice()).not.toEqual(blankB)
    expect(controller.getState().history.canUndo).toBe(true)
  })

  it('drops an uncommitted stroke when its active layer is deleted and records nothing', () => {
    const { controller, surface } = fixture()
    const layerA = 'layer-a'
    const layerB = 'layer-b'

    expect(controller.beginStroke()).toBe(true)
    controller.addStrokePoint({ x: 8, y: 8, pressure: 1, time: 0, hasPressure: true })

    // Deletion removes the layer's pixels from the backend, mirroring the
    // integrated painter's surface-layer sync.
    surface.removeLayer(layerA)
    controller.layer.remove(layerA)

    expect(controller.isStroking()).toBe(false)
    expect(controller.endStroke()).toBeNull()
    expect(controller.getState().history.canUndo).toBe(false)

    // Falls back to the surviving layer; painting there is unaffected.
    expect(controller.getState().activeLayerId).toBe(layerB)
    const patchB = stroke(controller, [{ x: 20, y: 20 }])
    expect(patchB?.layerId).toBe(layerB)
    expect(patchB && isEmpty(patchB.rect)).toBe(false)
  })

  it('keeps an earlier committed patch when the layer it belonged to is deleted afterwards', () => {
    const { controller } = fixture()
    const layerA = 'layer-a'

    const patchA = stroke(controller, [{ x: 10, y: 10 }])
    expect(patchA?.layerId).toBe(layerA)
    expect(controller.getState().history.canUndo).toBe(true)

    controller.layer.remove(layerA)
    // The committed patch record is untouched (still undoable against its own
    // layer id); deletion only changes the document layer stack.
    expect(patchA?.layerId).toBe(layerA)
    controller.undoStroke()
  })
})
