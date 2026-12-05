import React from 'react'
import { Button, Paragraph } from 'dracula-ui'
import Modal, { OpenModalButtonProps } from '../../atoms/modal/Modal'
import ExternalLink from '../../atoms/ExternalLink'
import { open } from '@tauri-apps/plugin-dialog'
import { useStore } from 'jotai'
import { SCENE_FILE_TYPE_EXTENSION, SCENE_FILE_TYPE_NAME } from '../../../constants'
import { useNotification } from '../../../hooks/useNotification'
import { Path } from '../../../model/Path'
import { SceneLoadManager } from '../../../service/SceneLoader'

class Props {}

const LoadSceneButton = (props: OpenModalButtonProps) => (
  <Button color="orange" size="xs" {...props}>
    Load
  </Button>
)

const LoadScene = ({}: Props): React.JSX.Element => {
  const store = useStore()
  const loadManagerRef = React.useRef<SceneLoadManager | null>(null)
  if (loadManagerRef.current === null) {
    loadManagerRef.current = new SceneLoadManager(store)
  }

  const notify = useNotification()
  const [isOpen, setIsOpen] = React.useState(false)

  const title = 'Load'
  const color = 'orange'

  const openLoadFileDialog = async () => {
    let rawFilePath: string | string[] | null

    try {
      // Open a selection dialog for scene files
      rawFilePath = await open({
        title: 'Load a scene',
        multiple: false,
        directory: false,
        filters: [
          {
            name: SCENE_FILE_TYPE_NAME,
            extensions: [SCENE_FILE_TYPE_EXTENSION],
          },
        ],
      })
    } catch (error: any) {
      notify.error(error?.message ?? 'Could not open the file dialog')
      return
    }

    // No file chosen
    if (rawFilePath === null || Array.isArray(rawFilePath)) return

    // Normalise path
    const filePath = Path.normalise(rawFilePath)

    // Run the complete, interruptible load chain. Starting another load while
    // this one is in flight invalidates this run inside SceneLoadManager.
    const toastId = notify.loading('Loading your scene...')

    try {
      const result = await loadManagerRef.current!.load(filePath)

      if (result.status === 'cancelled') {
        // A newer load superseded this one; its own toast reports the outcome.
        notify.dismiss(toastId)
        return
      }

      notify.success('Scene loaded successfully', { id: toastId })

      // Close modal
      setIsOpen(false)
    } catch (error: any) {
      notify.error(`Error while loading your scene: ${error?.message ?? error}`, {
        id: toastId,
      })
    }
  }

  return (
    <Modal
      title={title}
      button={LoadSceneButton}
      color={color}
      isOpen={isOpen}
      setIsOpen={setIsOpen}
    >
      <Paragraph>Load a scene file.</Paragraph>
      <Paragraph>All changes are saved automatically.</Paragraph>
      <Paragraph>
        please{' '}
        <ExternalLink
          title="use version control"
          href="https://en.wikipedia.org/wiki/Version_control"
        />{' '}
        or make backups.
      </Paragraph>

      <Button color={color} onClick={openLoadFileDialog}>
        Load Scene File
      </Button>
    </Modal>
  )
}

export default LoadScene
