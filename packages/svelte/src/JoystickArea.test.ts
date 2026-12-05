import { tick } from 'svelte'

import { createJoystick } from '@manapotion/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Joystick } from '@manapotion/core'
import type { SvelteComponent } from 'svelte'

import JoystickArea from './JoystickArea.svelte'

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

describe('JoystickArea Svelte wrapper - core cleanup wiring', () => {
  let container: HTMLDivElement
  let component: SvelteComponent | null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    component = null
  })

  afterEach(() => {
    component?.$destroy()
    component = null
    container.remove()
    document.body.innerHTML = ''
  })

  const mountArea = async (joystick: Joystick, onEndSpy?: (joystick: Joystick) => void) => {
    component = new JoystickArea({
      target: container,
      props: { joystick, containerProps: {} },
    })
    if (onEndSpy) {
      component.$on('end', (event: CustomEvent<Joystick>) => onEndSpy(event.detail))
    }
    await tick()
    const area = container.querySelector('div')!
    area.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
    return area
  }

  it('destroys the component and invokes the onMount cleanup so pending timers never fire', async () => {
    const joystick = createJoystick()
    const onEnd = vi.fn()
    const area = await mountArea(joystick, onEnd)

    dispatchTouch(area, 'touchstart', [{ id: 1, x: 10, y: 80 }])
    dispatchTouch(area, 'touchmove', [{ id: 1, x: 30, y: 80 }])
    dispatchTouch(area, 'touchend', [{ id: 1, x: 30, y: 80 }])

    expect(onEnd).toHaveBeenCalledTimes(1)

    // Svelte calls the cleanup returned from onMount on $destroy, which is
    // the function returned by mountJoystickArea.
    component?.$destroy()
    component = null

    await sleep(150)

    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(joystick.isActive).toBe(true)
    expect(joystick.identifier).toBe(1)
    expect(joystick.current.x).toBe(30)
  })

  it('a quick re-touch within the 50ms reset window belongs to the new finger', async () => {
    const joystick = createJoystick()
    const onEnd = vi.fn()
    const area = await mountArea(joystick, onEnd)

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

  it('completes the deferred 50ms reset and dispatches end after a normal touch', async () => {
    const joystick = createJoystick()
    const onEnd = vi.fn()
    const area = await mountArea(joystick, onEnd)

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
