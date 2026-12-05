import { act } from 'react'

import { createJoystick } from '@manapotion/core'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Joystick } from '@manapotion/core'
import type { Root } from 'react-dom/client'

import { JoystickArea } from './JoystickArea'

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

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

describe('JoystickArea React wrapper - core cleanup wiring', () => {
  let container: HTMLDivElement
  let root: Root | null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = null
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
    document.body.innerHTML = ''
  })

  const renderArea = (
    joystick: Joystick,
    callbacks: {
      onStart?: (joystick: Joystick) => void
      onMove?: (joystick: Joystick) => void
      onEnd?: (joystick: Joystick) => void
    },
  ) => {
    root = createRoot(container)
    act(() => {
      root!.render(<JoystickArea containerProps={{}} joystick={joystick} {...callbacks} />)
    })
    const area = container.querySelector('div')!
    area.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
    return area
  }

  it('unmounts the component and invokes the core cleanup so pending timers never fire', async () => {
    const joystick = createJoystick()
    const onStart = vi.fn()
    const onMove = vi.fn()
    const onEnd = vi.fn()
    const area = renderArea(joystick, { onStart, onMove, onEnd })

    dispatchTouch(area, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(area, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    dispatchTouch(area, 'touchend', [{ id: 1, x: 30, y: 80 }])

    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onEnd).toHaveBeenCalledTimes(1)

    // React unmount runs the useEffect cleanup, which is exactly the
    // function returned by mountJoystickArea.
    await act(async () => {
      root?.unmount()
    })
    root = null

    await sleep(150)

    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onEnd).toHaveBeenCalledTimes(1)
    // The cancelled 50ms reset must not have cleared the shared Joystick.
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(joystick.current.x).toBe(30)
  })

  it('a quick re-touch within the 50ms reset window belongs to the new finger', async () => {
    const joystick = createJoystick()
    const onEnd = vi.fn()
    const area = renderArea(joystick, { onEnd })

    dispatchTouch(area, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(area, 'touchend', [{ id: 1, x: 10, y: 80 }])

    await sleep(20)
    dispatchTouch(area, 'touchstart', [{ id: 2, x: 40, y: 40 }])
    dispatchTouch(area, 'touchmove', [{ id: 2, x: 60, y: 40 }])

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.current.x).toBe(60)

    await sleep(120)

    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(2)
    expect(joystick.current.x).toBe(60)
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('completes the deferred 50ms reset and calls onEnd after a normal touch', async () => {
    const joystick = createJoystick()
    const onEnd = vi.fn()
    const area = renderArea(joystick, { onEnd })

    dispatchTouch(area, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(area, 'touchmove', [{ id: 1, x: 30, y: 70 }])
    dispatchTouch(area, 'touchend', [{ id: 1, x: 30, y: 70 }])

    expect(onEnd).toHaveBeenCalledTimes(1)

    await sleep(90)

    expect(joystick.isActive).toBe(false)
    expect(joystick.identifier).toBeNull()
    expect(onEnd).toHaveBeenCalledTimes(2)
  })
})
