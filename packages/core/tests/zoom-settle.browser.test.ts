/**
 * Browser-tier tests for the zoom-finish boundary.
 *
 * The tier ladder lets a zoom gesture reuse the previous zoom's cache as a
 * scaled (stretched) blit (`'scaled'` / `'scaled-extend'`), gated on
 * `mode === 'zooming'`. The single event that leaves `'zooming'` must be one
 * atomic settle:
 *
 *   1. the static layer re-rasterizes at the live camera → crisp (`'full'`);
 *   2. the interactive layer (selection outline, resize/rotate handles,
 *      dragged node) repaints against that *same* camera → no chrome left
 *      one zoom behind the scene.
 *
 * Mid-gesture zoom steps must keep hitting the cheap reuse path (no per-step
 * full re-render), and starting a drag mid-zoom must paint the interactive
 * layer against the live camera immediately.
 */
import { describe, expect, test } from 'vitest'
import { createRenderer } from '../src/render'
import { createCanvasStore } from '../src/store'
import { type Node, asClientId, asNodeId } from '../src/types'

const makeCanvases = (w = 800, h = 600) => {
  const staticCanvas = document.createElement('canvas')
  const interactiveCanvas = document.createElement('canvas')
  for (const c of [staticCanvas, interactiveCanvas]) {
    c.style.width = `${w}px`
    c.style.height = `${h}px`
    document.body.appendChild(c)
  }
  return { staticCanvas, interactiveCanvas }
}

const cleanup = (...els: HTMLElement[]) => {
  for (const el of els) el.remove()
}

const waitFrame = (): Promise<void> =>
  new Promise(resolve => requestAnimationFrame(() => resolve()))

const wait2 = async (): Promise<void> => {
  await waitFrame()
  await waitFrame()
}

const rectNode = (id: string, overrides: Partial<Node> = {}): Node => ({
  id: asNodeId(id),
  type: 'rect',
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  angle: 0,
  z: 0,
  groups: [],
  ...overrides,
})

/** Non-transparent bounding box of a canvas backing store, in device px. */
const alphaBox = (
  canvas: HTMLCanvasElement,
): { minX: number; minY: number; maxX: number; maxY: number } | null => {
  const ctx = canvas.getContext('2d')!
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      if (d[(y * canvas.width + x) * 4 + 3]! > 0) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY }
}

/**
 * Asserts the interactive chrome is drawn under the given camera. Handles are
 * constant screen size, so the painted box is the node rect expanded by a
 * handle half-width on the right/bottom (the rotation handle also extends
 * above the top edge, so the top is left to the camera-fields assertions).
 */
const expectBoxFollowsCamera = (
  box: { minX: number; minY: number; maxX: number; maxY: number } | null,
  rect: { x: number; y: number; w: number; h: number },
  camera: { x: number; y: number; z: number },
  dpr: number,
) => {
  expect(box).not.toBeNull()
  const handleOverhang = 7 // RESIZE_HANDLE_SIZE_PX / 2, in device px
  const left = (rect.x - camera.x) * camera.z * dpr
  const right = (rect.x + rect.w - camera.x) * camera.z * dpr
  const bottom = (rect.y + rect.h - camera.y) * camera.z * dpr
  // 1px stroke + sub-pixel rounding on each edge.
  const slack = 8
  expect(Math.abs(box!.minX - (left - handleOverhang))).toBeLessThan(slack)
  expect(Math.abs(box!.maxX - (right + handleOverhang))).toBeLessThan(slack)
  expect(Math.abs(box!.maxY - (bottom + handleOverhang))).toBeLessThan(slack)
}

const setup = () => {
  const { staticCanvas, interactiveCanvas } = makeCanvases()
  const store = createCanvasStore({ clientId: asClientId('u-test') })
  const renderer = createRenderer({
    store,
    staticCanvas,
    interactiveCanvas,
    width: 800,
    height: 600,
  })
  store.addNode(rectNode('n-1'))
  store.setSelection([asNodeId('n-1')])
  return { staticCanvas, interactiveCanvas, store, renderer }
}

const dprOf = (canvas: HTMLCanvasElement) =>
  canvas.width / Number.parseFloat(canvas.style.width || '1')

/** Simulates the user's wheel/pinch gesture: enter zooming + change camera. */
const zoomStep = async (
  store: ReturnType<typeof createCanvasStore>,
  renderer: ReturnType<typeof createRenderer>,
  patch: Partial<{ x: number; y: number; z: number }>,
) => {
  store.setInteractionState({ mode: 'zooming' })
  const cam = store.getCamera()
  store.setCamera({ ...cam, ...patch })
  await wait2()
  return renderer.getLastDrawPath()
}

describe('zoom-finish boundary', () => {
  test('mid-gesture zoom steps keep reusing the scaled cache (no per-step full render)', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    expect(await zoomStep(store, renderer, { z: 1.2 })).toBe('scaled')
    // A SECOND step within the same gesture must also stay on the reuse path —
    // the settle re-rasterize is the exit, not every motion tick.
    expect(await zoomStep(store, renderer, { z: 1.5 })).toBe('scaled')
    await wait2()
    expect(await zoomStep(store, renderer, { x: 30, y: 20 })).toBe('scaled')

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('leaving zooming re-rasterizes the static layer at the live camera', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    expect(await zoomStep(store, renderer, { z: 1.5 })).toBe('scaled')
    store.setInteractionState({ mode: 'idle' })
    await wait2()
    expect(renderer.getLastDrawPath()).toBe('full')

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('leaving zooming into a non-cache-staling mode is still a full settle', async () => {
    // marqueeing / creating-shape / editing do not (and should not) stale the
    // cache via their own branch — but the zoom-finish boundary must still
    // force the crisp re-raster, regardless of the exit target.
    for (const mode of ['marqueeing', 'creating-shape', 'editing'] as const) {
      const { staticCanvas, interactiveCanvas, store, renderer } = setup()
      renderer.start()
      await wait2()
      expect(await zoomStep(store, renderer, { z: 1.5 })).toBe('scaled')

      store.setInteractionState({
        mode,
        ...(mode === 'creating-shape'
          ? { createDraftRect: { x: 10, y: 10, w: 40, h: 40 }, createTool: 'rect' }
          : {}),
      })
      await wait2()
      expect(renderer.getLastDrawPath()).toBe('full')

      renderer.dispose()
      cleanup(staticCanvas, interactiveCanvas)
    }
  })

  test('zoom settle repaints the interactive chrome against the new camera', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    // Select in idle so the chrome is drawn at the original camera first.
    expect(renderer.getLastInteractivePaint().z).toBe(store.getCamera().z)

    expect(await zoomStep(store, renderer, { z: 1.5, x: 50, y: 30 })).toBe('scaled')
    // During the gesture the interactive chrome paints against the live camera
    // too (it is re-marked dirty on every camera change), but the assertion we
    // care about is right after settle — do that below.
    store.setInteractionState({ mode: 'idle' })
    await wait2()

    const camera = store.getCamera()
    expect(renderer.getLastDrawPath()).toBe('full')
    const paint = renderer.getLastInteractivePaint()
    expect(paint.x).toBe(camera.x)
    expect(paint.y).toBe(camera.y)
    expect(paint.z).toBe(camera.z)
    expect(paint.mode).toBe('idle')

    // And the pixels agree: the selected node's chrome box sits where the
    // live camera says it should, not where the pre-zoom camera would.
    expectBoxFollowsCamera(
      alphaBox(interactiveCanvas),
      { x: 100, y: 100, w: 200, h: 100 },
      camera,
      dprOf(interactiveCanvas),
    )

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('zoom settle then immediate drag: chrome follows the new camera, no misalignment', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    expect(await zoomStep(store, renderer, { z: 1.5, x: 50, y: 30 })).toBe('scaled')

    // The user releases zoom and, in the very next input, grabs the node and
    // drags it. Both mode flips may coalesce into a single frame.
    store.setInteractionState({ mode: 'idle' })
    store.setInteractionState({
      mode: 'dragging',
      draggedIds: [asNodeId('n-1')],
      dragOriginals: [{ id: asNodeId('n-1'), x: 100, y: 100, w: 200, h: 100, angle: 0 }],
      dragDelta: { x: 20, y: 10 },
    })
    await wait2()

    const camera = store.getCamera()
    expect(renderer.getLastDrawPath()).toBe('full')
    const paint = renderer.getLastInteractivePaint()
    expect(paint.x).toBe(camera.x)
    expect(paint.y).toBe(camera.y)
    expect(paint.z).toBe(camera.z)
    expect(paint.mode).toBe('dragging')

    // The dragged node is painted at its uncommitted (origin + delta) position
    // under the live camera — the viewer sees it under the cursor, not shifted.
    expectBoxFollowsCamera(
      alphaBox(interactiveCanvas),
      { x: 120, y: 110, w: 200, h: 100 },
      camera,
      dprOf(interactiveCanvas),
    )

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('drag started mid-zoom paints the interactive layer against the live camera', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    expect(await zoomStep(store, renderer, { z: 1.5, x: 50, y: 30 })).toBe('scaled')

    // No settle in between: the pointer-down grabs a node while the zoom
    // gesture's motion is still the most recent state.
    store.setInteractionState({
      mode: 'dragging',
      draggedIds: [asNodeId('n-1')],
      dragOriginals: [{ id: asNodeId('n-1'), x: 100, y: 100, w: 200, h: 100, angle: 0 }],
      dragDelta: { x: 20, y: 10 },
    })
    await wait2()

    const camera = store.getCamera()
    // Zoom→drag is itself an exit from zooming → one full settle.
    expect(renderer.getLastDrawPath()).toBe('full')
    const paint = renderer.getLastInteractivePaint()
    expect(paint.x).toBe(camera.x)
    expect(paint.y).toBe(camera.y)
    expect(paint.z).toBe(camera.z)
    expect(paint.mode).toBe('dragging')

    expectBoxFollowsCamera(
      alphaBox(interactiveCanvas),
      { x: 120, y: 110, w: 200, h: 100 },
      camera,
      dprOf(interactiveCanvas),
    )

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('extreme zoom-out with an out-of-bounds reuse rect falls back to full + stays in sync', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    // Beyond the scaled-blit ratio cap → the mid-gesture step itself must fall
    // back to a full render (not a stretched blit).
    expect(await zoomStep(store, renderer, { z: 6 })).toBe('full')
    // ...and the interactive chrome already tracks that fallback camera.
    const afterFallback = renderer.getLastInteractivePaint()
    const camera = store.getCamera()
    expect(afterFallback.x).toBe(camera.x)
    expect(afterFallback.y).toBe(camera.y)
    expect(afterFallback.z).toBe(camera.z)

    store.setInteractionState({ mode: 'idle' })
    await wait2()
    expect(renderer.getLastDrawPath()).toBe('full')
    const paint = renderer.getLastInteractivePaint()
    expect(paint.x).toBe(camera.x)
    expect(paint.y).toBe(camera.y)
    expect(paint.z).toBe(camera.z)

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('re-entering zooming after a settle reuses the freshly baked cache', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    expect(await zoomStep(store, renderer, { z: 1.5 })).toBe('scaled')
    store.setInteractionState({ mode: 'idle' })
    await wait2()
    expect(renderer.getLastDrawPath()).toBe('full')

    // Burst 2: entering zooming again must NOT invalidate — the cache baked by
    // the settle is at the current zoom, so the very next step hits 'scaled'.
    store.setInteractionState({ mode: 'zooming' })
    await wait2()
    expect(renderer.getLastDrawPath()).not.toBe('full')
    expect(await zoomStep(store, renderer, { z: 1.7 })).toBe('scaled')

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })

  test('interaction events that are not zoom-related do not force a settle', async () => {
    const { staticCanvas, interactiveCanvas, store, renderer } = setup()
    renderer.start()
    await wait2()

    // Re-present the static layer (a pure camera event on a valid cache) so the
    // recorded path is a cheap tier, then flip to a non-zoom mode. That mode
    // has no static-side effect, so the static path must stay put — only the
    // interactive layer repaints. (Asserting `not 'full'` alone is too weak:
    // `getLastDrawPath` reports the *last* paint, which is still the init
    // render here.)
    store.setCamera({ ...store.getCamera() })
    await wait2()
    const beforeModeFlip = renderer.getLastDrawPath()
    expect(beforeModeFlip).toBe('present')

    store.setInteractionState({ mode: 'marqueeing', marqueeRect: { x: 0, y: 0, w: 10, h: 10 } })
    await wait2()
    expect(renderer.getLastDrawPath()).toBe(beforeModeFlip)
    expect(renderer.getLastInteractivePaint().mode).toBe('marqueeing')

    renderer.dispose()
    cleanup(staticCanvas, interactiveCanvas)
  })
})
