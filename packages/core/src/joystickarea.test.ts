import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Joystick } from './stores/joysticksStore'

import { mountJoystickArea } from './joystickarea'
import { createJoystick } from './stores/joysticksStore'

type TouchSpec = { id: number; x: number; y: number }

type TouchEventKind = 'touchstart' | 'touchmove' | 'touchend'

/**
 * Build a minimal TouchList-like object. mountJoystickArea only relies on
 * `changedTouches.length` and `changedTouches.item(i)`, so hand-rolled touch
 * records are enough and work identically in jsdom and browsers.
 */
const createChangedTouches = (specs: TouchSpec[]) => {
  const touches = specs.map(({ id, x, y }) => ({
    identifier: id,
    clientX: x,
    clientY: y,
  }))
  return {
    length: touches.length,
    item: (index: number) => touches[index] as Touch,
  }
}

const dispatchTouch = (element: HTMLElement, kind: TouchEventKind, specs: TouchSpec[]) => {
  const event = new Event(kind, { bubbles: true, cancelable: true }) as unknown as TouchEvent
  Object.defineProperty(event, 'changedTouches', {
    value: createChangedTouches(specs),
    configurable: true,
  })
  element.dispatchEvent(event)
  return event
}

/** jsdom reports a zeroed rect; give the area a predictable 100x100 box. */
const createAreaElement = () => {
  const element = document.createElement('div')
  element.style.width = '100px'
  element.style.height = '100px'
  element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  document.body.appendChild(element)
  return element
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

describe('mountJoystickArea timer and touch-session lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('A1: unmounting immediately cancels the movement and end timers and never calls callbacks afterwards', () => {
    const joystick = createJoystick()
    const element = createAreaElement()
    const onStart = vi.fn()
    const onMove = vi.fn()
    const onEnd = vi.fn()

    const unmount = mountJoystickArea({ joystick, element, onStart, onMove, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 70 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 30, y: 70 }])

    // One synchronous move callback and one synchronous end callback so far.
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onEnd).toHaveBeenCalledTimes(1)

    unmount()

    // Wait well past both the 70ms movement reset and the 50ms end reset.
    vi.advanceTimersByTime(300)

    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onStart).toHaveBeenCalledTimes(1)

    // The old timers must not have run resetJoystick(): the touch state that
    // was written before unmount is still there.
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(joystick.current.x).toBe(30)
    expect(joystick.current.y).toBe(30)
    expect(joystick.origin.x).toBe(10)
    expect(joystick.origin.y).toBe(20)

    // Listeners are removed as well: a late event on the detached area does
    // not reach the old handlers.
    dispatchTouch(element, 'touchstart', [{ id: 2, x: 0, y: 0 }])
    dispatchTouch(element, 'touchmove', [{ id: 2, x: 50, y: 50 }])
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledTimes(1)
  })

  it('A2: remounting on the same element lets a new touch own the shared Joystick and old timers cannot pollute it', () => {
    const joystick = createJoystick()
    const element = createAreaElement()

    const first = { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn() }
    const unmountFirst = mountJoystickArea({ joystick, element, ...first })

    // First touch: start + move, arming the 70ms movement reset at t=70.
    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    expect(joystick.movement.x).toBe(20)

    // Advance partway so the old timer's deadline differs from the new one.
    vi.advanceTimersByTime(30)

    // Layout switch: unmount the old area and remount a fresh one on the
    // same DOM element with the same shared Joystick.
    unmountFirst()
    const second = { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn() }
    const unmountSecond = mountJoystickArea({ joystick, element, ...second })

    // The stale identifier left by the unmounted touch must not block the
    // new touch from being claimed.
    dispatchTouch(element, 'touchstart', [{ id: 2, x: 5, y: 80 }])
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)

    dispatchTouch(element, 'touchmove', [{ id: 2, x: 25, y: 80 }])
    expect(joystick.current.x).toBe(25)
    expect(joystick.movement.x).toBe(20)

    // Reach the OLD movement timer's original deadline (t=70 on the clock
    // started by the first move); the new touch's own reset is due at t=100.
    vi.advanceTimersByTime(40)

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.current.x).toBe(25)
    expect(joystick.movement.x).toBe(20)

    // The old mount produced no late callbacks after unmount.
    expect(first.onMove).toHaveBeenCalledTimes(1)
    expect(first.onEnd).not.toHaveBeenCalled()
    expect(second.onStart).toHaveBeenCalledTimes(1)
    expect(second.onMove).toHaveBeenCalledTimes(1)
    expect(second.onEnd).not.toHaveBeenCalled()

    // The new touch's own 70ms zeroing still works and is scoped to it.
    vi.advanceTimersByTime(30)
    expect(joystick.movement.x).toBe(0)
    expect(second.onMove).toHaveBeenCalledTimes(2)
    const lastSecondMove = second.onMove.mock.calls[
      second.onMove.mock.calls.length - 1
    ]?.[0] as Joystick
    expect(lastSecondMove.movement).toEqual({ x: 0, y: 0 })

    unmountSecond()
  })

  it('A2b: remounting onto a brand-new element after an active touch keeps the new state isolated', () => {
    const joystick = createJoystick()
    const oldElement = createAreaElement()
    const unmountOld = mountJoystickArea({ joystick, element: oldElement })

    dispatchTouch(oldElement, 'touchstart', [{ id: 7, x: 10, y: 80 }])
    dispatchTouch(oldElement, 'touchmove', [{ id: 7, x: 40, y: 80 }])

    unmountOld()

    const newElement = createAreaElement()
    const onStart = vi.fn()
    const onMove = vi.fn()
    const unmountNew = mountJoystickArea({ joystick, element: newElement, onStart, onMove })

    dispatchTouch(newElement, 'touchstart', [{ id: 8, x: 20, y: 60 }])
    dispatchTouch(newElement, 'touchmove', [{ id: 8, x: 45, y: 60 }])

    vi.advanceTimersByTime(200)

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(8)
    expect(joystick.origin.x).toBe(20)
    expect(joystick.origin.y).toBe(40)
    expect(joystick.current.x).toBe(45)
    expect(joystick.current.y).toBe(40)
    // The new touch's movement reset has had time to run exactly once for
    // the new session; the old area's timer is gone.
    expect(joystick.movement).toEqual({ x: 0, y: 0 })
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledTimes(2)

    unmountNew()
  })

  it('A3: a touchstart inside the 50ms end-reset window cancels the old reset and owns the Joystick', () => {
    const joystick = createJoystick()
    const element = createAreaElement()
    const onStart = vi.fn()
    const onMove = vi.fn()
    // The Joystick argument is the shared mutable object, so snapshot the
    // identifier at callback time to attribute the end notification correctly.
    const endedIdentifiers: Array<number | null> = []
    const onEnd = vi.fn((j: Joystick) => endedIdentifiers.push(j.identifier))

    mountJoystickArea({ joystick, element, onStart, onMove, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 30, y: 80 }])

    // 20ms into the 50ms reset window, a new finger arrives.
    vi.advanceTimersByTime(20)
    dispatchTouch(element, 'touchstart', [{ id: 2, x: 5, y: 80 }])

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.current.x).toBe(5)
    expect(onStart).toHaveBeenCalledTimes(2)

    dispatchTouch(element, 'touchmove', [{ id: 2, x: 25, y: 80 }])
    expect(joystick.movement.x).toBe(20)

    // Cross the OLD end-reset deadline (50ms after the first touchend).
    vi.advanceTimersByTime(40)

    // The old reset must not have run: the new touch is still fully active.
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.current.x).toBe(25)
    expect(joystick.current.y).toBe(20)
    expect(joystick.movement.x).toBe(20)

    // Only the immediate onEnd of the first touch fired; the delayed reset
    // notification was cancelled.
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(endedIdentifiers).toEqual([1])

    // The new touch's own 70ms movement zeroing still fires afterwards.
    vi.advanceTimersByTime(40)
    expect(joystick.movement).toEqual({ x: 0, y: 0 })
    expect(onMove).toHaveBeenCalledTimes(3)
  })

  it('A3b: a rapid re-touch reusing the same identifier is accepted and not reset by the old timer', () => {
    const joystick = createJoystick()
    const element = createAreaElement()
    const onEnd = vi.fn()
    mountJoystickArea({ joystick, element, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 10, y: 80 }])

    vi.advanceTimersByTime(10)
    dispatchTouch(element, 'touchstart', [{ id: 1, x: 40, y: 40 }])

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(joystick.current.x).toBe(40)
    expect(joystick.current.y).toBe(60)

    vi.advanceTimersByTime(100)

    // The cancelled 50ms reset never cleared the reused-identifier touch.
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(joystick.current.x).toBe(40)
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('A4: a normal touch still resets ~50ms after touchend and notifies onEnd', () => {
    const joystick = createJoystick()
    const element = createAreaElement()
    const onEnd = vi.fn()
    mountJoystickArea({ joystick, element, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 70 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 30, y: 70 }])

    // touchend immediately zeroes movement and notifies once; the full reset
    // is deferred by 50ms.
    expect(joystick.movement).toEqual({ x: 0, y: 0 })
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)

    vi.advanceTimersByTime(49)
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(onEnd).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)

    expect(joystick.isActive).toBe(false)
    expect(joystick.identifier).toBeNull()
    expect(joystick.origin).toEqual({
      x: null,
      y: null,
      angle: null,
      distance: null,
      distanceRatio: null,
    })
    expect(joystick.follow).toEqual({
      x: null,
      y: null,
      angle: null,
      distance: null,
      distanceRatio: null,
    })
    expect(joystick.current).toEqual({ x: null, y: null })
    expect(joystick.movement).toEqual({ x: 0, y: 0 })

    // The deferred reset also notifies onEnd, matching the legacy contract.
    expect(onEnd).toHaveBeenCalledTimes(2)
    const lastEnd = onEnd.mock.calls[onEnd.mock.calls.length - 1]?.[0] as Joystick
    expect(lastEnd).toBe(joystick)
    expect(lastEnd.isActive).toBe(false)
  })

  it('A5: the 70ms movement zeroing fires for the current touch and later touches keep working', () => {
    const joystick = createJoystick()
    const element = createAreaElement()
    const onMove = vi.fn()
    const onEnd = vi.fn()
    mountJoystickArea({ joystick, element, onMove, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    expect(joystick.movement.x).toBe(20)

    vi.advanceTimersByTime(69)
    expect(joystick.movement.x).toBe(20)
    expect(onMove).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)

    expect(joystick.movement).toEqual({ x: 0, y: 0 })
    expect(onMove).toHaveBeenCalledTimes(2)
    const lastMoveAfterReset = onMove.mock.calls[onMove.mock.calls.length - 1]?.[0] as Joystick
    expect(lastMoveAfterReset.movement).toEqual({ x: 0, y: 0 })

    // The finger is still the active one; ending it and starting a fresh
    // touch must write fresh movement that the new session's timer owns.
    dispatchTouch(element, 'touchend', [{ id: 1, x: 30, y: 80 }])
    vi.advanceTimersByTime(60) // let the 50ms end reset complete

    dispatchTouch(element, 'touchstart', [{ id: 2, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 2, x: 40, y: 80 }])
    expect(joystick.identifier).toBe(2)
    expect(joystick.movement.x).toBe(30)

    vi.advanceTimersByTime(70)
    expect(joystick.movement).toEqual({ x: 0, y: 0 })
  })

  it('ignores extra fingers while one touch is tracked and ignores moves for unknown identifiers', () => {
    const joystick = createJoystick()
    const element = createAreaElement()
    const onStart = vi.fn()
    const onMove = vi.fn()
    mountJoystickArea({ joystick, element, onStart, onMove })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchstart', [{ id: 2, x: 90, y: 10 }])
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(joystick.identifier).toBe(1)

    // A move for the ignored second finger must not update the joystick.
    dispatchTouch(element, 'touchmove', [{ id: 2, x: 80, y: 20 }])
    expect(joystick.current.x).toBe(10)

    // The tracked finger's move is processed.
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 25, y: 80 }])
    expect(joystick.current.x).toBe(25)
    expect(onMove).toHaveBeenCalledTimes(1)
  })

  it('works with real timers: normal end resets and notifies onEnd after roughly 50ms', async () => {
    vi.useRealTimers()

    const joystick = createJoystick()
    const element = createAreaElement()
    const onEnd = vi.fn()
    mountJoystickArea({ joystick, element, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 30, y: 80 }])

    expect(onEnd).toHaveBeenCalledTimes(1)

    await sleep(20)
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)

    await sleep(60) // total ~80ms > 50ms

    expect(joystick.isActive).toBe(false)
    expect(joystick.identifier).toBeNull()
    expect(onEnd).toHaveBeenCalledTimes(2)
  })

  it('exposes the cleanup contract used by every framework wrapper', () => {
    const joystick: Joystick = createJoystick()
    const element = createAreaElement()
    const cleanup = mountJoystickArea({ joystick, element })

    expect(typeof cleanup).toBe('function')

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 0, y: 0 }])
    expect(joystick.isActive).toBe(true)

    cleanup()
    // Idempotent-ish safety: calling the returned cleanup again must not throw.
    expect(() => cleanup()).not.toThrow()
  })
})
