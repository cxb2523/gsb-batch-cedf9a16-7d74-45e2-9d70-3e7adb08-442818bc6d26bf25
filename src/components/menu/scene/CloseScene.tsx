import React from 'react'
import { Button } from 'dracula-ui'
import { useAtomValue, useSetAtom } from 'jotai'
import { useNotification } from '../../../hooks/useNotification'
import { isSceneOpenState, resetSceneEditorAction } from '../../../state/SceneState'

interface Props {}

const CloseScene = ({}: Props): React.JSX.Element => {
  const resetEditor = useSetAtom(resetSceneEditorAction)
  const notify = useNotification()
  const isSceneOpen = useAtomValue(isSceneOpenState)

  const closeScene = () => {
    // Reset the whole editor, including sprite list, selection and copy cache.
    resetEditor()
    notify.success('Scene closed')
  }

  return (
    <div>
      <Button size="xs" color="purple" disabled={!isSceneOpen} onClick={closeScene}>
        Close
      </Button>
    </div>
  )
}

export default CloseScene
