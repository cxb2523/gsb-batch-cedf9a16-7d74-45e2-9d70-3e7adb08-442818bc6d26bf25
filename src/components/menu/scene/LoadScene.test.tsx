import React from 'react'
import { createStore, Provider } from 'jotai'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'
import type { DirEntry } from '@tauri-apps/plugin-fs'

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }))
const toastMock = vi.hoisted(() => ({
  loading: vi.fn(() => 'loading-toast-id'),
  success: vi.fn(),
  error: vi.fn(),
  dismiss: vi.fn(),
  promise: vi.fn(),
  remove: vi.fn(),
  custom: vi.fn(),
}))
const fsMock = vi.hoisted(() => ({
  readTextFile: vi.fn(),
  readDir: vi.fn(),
  readFile: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: dialogMock.open }))
vi.mock('react-hot-toast', () => ({ default: toastMock }))
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: fsMock.readTextFile,
  readDir: fsMock.readDir,
  readFile: fsMock.readFile,
}))

import LoadScene from './LoadScene'
import { isSceneLoadedState, sceneState } from '../../../state/SceneState'
import { allSpritesState } from '../../../state/SpritesState'
import { createSceneFixture, type SceneFixture } from '../../../test/fixtures'

const fixtures: SceneFixture[] = []

afterEach(async () => {
  cleanup()
  vi.clearAllMocks()
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()))
})

beforeEach(() => {
  fsMock.readTextFile.mockImplementation((path: string) => readFile(path, 'utf8'))
  fsMock.readFile.mockImplementation((path: string) => readFile(path))
  fsMock.readDir.mockImplementation(async (directory: string) => {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries.map((entry): DirEntry => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
      isSymlink: entry.isSymbolicLink(),
    }))
  })
})

const renderLoadScene = (store: ReturnType<typeof createStore>) =>
  render(
    <Provider store={store}>
      <LoadScene />
    </Provider>,
  )

const openLoadModalAndConfirm = async () => {
  // The toolbar trigger button labelled "Load".
  const trigger = screen.getByRole('button', { name: 'Load' })
  fireEvent.click(trigger)

  const confirm = await screen.findByRole('button', { name: 'Load Scene File' })
  fireEvent.click(confirm)
}

describe('LoadScene component', () => {
  it('runs the full chain through the UI and reports success with decoded sprite dimensions', async () => {
    const fixture = await createSceneFixture({
      sceneName: 'UI Loaded Scene',
      sprites: [{ id: 'ui-hero', file: 'ui-hero.png', width: 42, height: 21, multiplier: 100 }],
    })
    fixtures.push(fixture)
    dialogMock.open.mockResolvedValue(fixture.scenePath)

    const store = createStore()
    renderLoadScene(store)

    await openLoadModalAndConfirm()

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('Scene loaded successfully', {
        id: 'loading-toast-id',
      }),
    )

    expect(toastMock.error).not.toHaveBeenCalled()
    expect(store.get(isSceneLoadedState)).toBe(true)
    expect(store.get(sceneState).name).toBe('UI Loaded Scene')
    expect(
      store.get(allSpritesState).metas.map((meta) => [meta.spriteWidth, meta.spriteHeight]),
    ).toEqual([[42, 21]])

    // The modal closes after a successful load.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Load Scene File' })).toBeNull(),
    )
  })

  it('shows an error notification and leaves the scene unloaded when the file is invalid', async () => {
    const fixture = await createSceneFixture({ sceneContents: '{ broken scene json' })
    fixtures.push(fixture)
    dialogMock.open.mockResolvedValue(fixture.scenePath)

    const store = createStore()
    renderLoadScene(store)

    await openLoadModalAndConfirm()

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        expect.stringContaining('Error while loading your scene'),
        { id: 'loading-toast-id' },
      ),
    )

    const errorCall = toastMock.error.mock.calls[0]
    expect(String(errorCall[0])).toContain('Error while loading your scene:')

    expect(store.get(isSceneLoadedState)).toBe(false)
    expect(store.get(allSpritesState).datas).toEqual([])
    // The modal stays open so the user can retry.
    expect(screen.getByRole('button', { name: 'Load Scene File' })).toBeInTheDocument()
  })

  it('does nothing when the user cancels the file dialog', async () => {
    dialogMock.open.mockResolvedValue(null)
    const store = createStore()
    renderLoadScene(store)

    const trigger = screen.getByRole('button', { name: 'Load' })
    fireEvent.click(trigger)
    const confirm = await screen.findByRole('button', { name: 'Load Scene File' })
    fireEvent.click(confirm)

    // Give the handler a tick to (not) run.
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(toastMock.loading).not.toHaveBeenCalled()
    expect(store.get(isSceneLoadedState)).toBe(false)
  })
})
