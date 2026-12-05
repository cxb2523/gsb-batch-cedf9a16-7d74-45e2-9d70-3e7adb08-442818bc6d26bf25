import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createJoystick, mountJoystickArea } from './index'

type TouchSpec = { id: number; x: number; y: number }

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

const dispatchTouch = (
  element: HTMLElement,
  kind: 'touchstart' | 'touchmove' | 'touchend',
  specs: TouchSpec[],
) => {
  const event = new Event(kind, { bubbles: true, cancelable: true }) as unknown as TouchEvent
  Object.defineProperty(event, 'changedTouches', {
    value: createChangedTouches(specs),
    configurable: true,
  })
  element.dispatchEvent(event)
}

describe('@manapotion/vanilla JoystickArea entry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('exports mountJoystickArea from the vanilla entry and its cleanup cancels pending timers', () => {
    const joystick = createJoystick()
    const element = document.createElement('div')
    element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
    document.body.appendChild(element)

    const onEnd = vi.fn()
    const unmount = mountJoystickArea({ joystick, element, onEnd })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 30, y: 80 }])
    expect(onEnd).toHaveBeenCalledTimes(1)

    // The vanilla example keeps the returned handle and calls it on layout
    // switches / teardown (examples/vanilla/src/App.ts).
    unmount()
    vi.advanceTimersByTime(200)

    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
  })

  it('keeps a fast re-touch consistent through the vanilla entry', () => {
    const joystick = createJoystick()
    const element = document.createElement('div')
    element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
    document.body.appendChild(element)

    mountJoystickArea({ joystick, element })

    dispatchTouch(element, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(element, 'touchend', [{ id: 1, x: 10, y: 80 }])
    vi.advanceTimersByTime(20)
    dispatchTouch(element, 'touchstart', [{ id: 2, x: 40, y: 40 }])
    dispatchTouch(element, 'touchmove', [{ id: 2, x: 60, y: 40 }])

    vi.advanceTimersByTime(120)

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.current.x).toBe(60)
  })
})
