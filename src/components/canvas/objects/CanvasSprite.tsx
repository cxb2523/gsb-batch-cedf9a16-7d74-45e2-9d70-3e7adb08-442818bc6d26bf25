import useImage from 'use-image'
import { Image as KonvaImage } from 'react-konva'
import React, { useEffect } from 'react'
import { KonvaNodeEvents } from 'react-konva'
import { ImageConfig } from 'konva/lib/shapes/Image'
import Konva from 'konva'
import { useAtom } from 'jotai'
import {
  selectedSpriteIdsState,
  spriteDatasWithId,
  spriteMetasWithId,
} from '../../../state/SpritesState'
import { SpriteTransformer } from './SpriteTransformer'
import { noop } from 'lodash'

interface Props extends KonvaNodeEvents, Partial<ImageConfig> {
  id: string
}

export const CanvasSprite = ({ id, ...props }: Props) => {
  const ref = React.useRef<Konva.Node>(null)
  const [selectedIds, setSelectedIds] = useAtom(selectedSpriteIdsState)
  const [spriteData, setSpriteData] = useAtom(spriteDatasWithId(id))
  const [spriteMeta, setSpriteMeta] = useAtom(spriteMetasWithId(id))

  const isSelected = selectedIds.includes(id)

  const { scale, rotation, position, opacity, locked } = spriteData
  const { src, isDragging } = spriteMeta

  const [htmlImageElement] = useImage(src)
  // Prefer the decoded element's intrinsic size, but fall back to the real
  // dimensions that the scene load chain baked into the meta. This keeps the
  // centering offset (and thus drag position) correct on the very first
  // render, instead of using the 100x100 defaults or 0x0.
  const width = htmlImageElement?.naturalWidth || htmlImageElement?.width || spriteMeta.spriteWidth
  const height =
    htmlImageElement?.naturalHeight || htmlImageElement?.height || spriteMeta.spriteHeight

  const scaleX = Number(scale.x)
  const scaleY = Number(scale.y)

  // When the image loads in the component, make sure the meta carries the real
  // width and height, needed for weight calculations and for sprites created
  // by drag-and-drop (which do not go through the scene load chain).
  useEffect(() => {
    if (!htmlImageElement) return
    const realWidth = htmlImageElement.naturalWidth || htmlImageElement.width
    const realHeight = htmlImageElement.naturalHeight || htmlImageElement.height
    if (!realWidth || !realHeight) return
    setSpriteMeta((meta) =>
      meta.spriteWidth === realWidth && meta.spriteHeight === realHeight
        ? meta
        : { ...meta, spriteWidth: realWidth, spriteHeight: realHeight },
    )
  }, [htmlImageElement, setSpriteMeta])

  const onDragStart = (_e: Konva.KonvaEventObject<DragEvent>) => {
    setSpriteMeta((meta) => ({ ...meta, isDragging: true }))
  }

  const onDragEnd = (e: Konva.KonvaEventObject<DragEvent>) => {
    setSpriteData((data) => ({
      ...data,
      position: {
        x: Number(e.target.x().toFixed(0)),
        y: Number(e.target.y().toFixed(0)),
        z: Number(Number(data.position.z).toFixed(0)),
      },
    }))
    setSpriteMeta((meta) => ({ ...meta, isDragging: false }))
  }

  const onDoubleClick = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    onClick(e)
  }

  const onClick = (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
    // prevent deselection by clicking on the canvas
    e.cancelBubble = true

    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((selectedId) => selectedId !== id))
    } else if (e.evt.shiftKey) {
      setSelectedIds([...selectedIds, id])
    } else {
      setSelectedIds([id])
    }
  }

  const onTransformEnd = (_e: Konva.KonvaEventObject<Event>) => {
    const node = ref.current
    if (!node) return

    const scaleX = node.scaleX().toFixed(2)
    const scaleY = node.scaleY().toFixed(2)
    const rotation = Number(node.rotation().toFixed(0)) as Rotation
    setSpriteData((data) => ({ ...data, scale: { x: scaleX, y: scaleY, z: '1.0' }, rotation }))
  }

  const draggable = !(locked && !isSelected)

  return (
    <>
      {isSelected && <SpriteTransformer nodeRef={ref} />}
      <KonvaImage
        // @ts-ignore
        ref={ref}
        draggable={draggable}
        shadowOffsetX={isDragging ? 10 : 5}
        shadowOffsetY={isDragging ? 10 : 5}
        shadowColor="rgba(0, 0, 0, 0.5)"
        shadowBlur={10}
        shadowOpacity={0.6}
        {...props}
        {...spriteMeta}
        id={id}
        image={htmlImageElement}
        x={position.x}
        y={position.y}
        offsetX={width / 2}
        offsetY={height / 2}
        rotation={rotation}
        scaleX={scaleX}
        scaleY={scaleY}
        opacity={opacity}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onClick={locked ? noop : onClick}
        onDblClick={onDoubleClick}
        onTap={locked ? noop : onClick}
        onDblTap={onDoubleClick}
        onTransformEnd={onTransformEnd}
      />
    </>
  )
}
