/**
 * Weight derived from the real (decoded) sprite size, its scale and the
 * configurable size-to-weight multiplier.
 *
 * The same formula is used while loading a scene (so persisted weights that
 * were calculated with the 100x100 fallback are corrected) and by the
 * inspector when the multiplier or the size-based weighting toggle changes.
 */
export const calculateSpriteWeight = (
  width: number,
  height: number,
  scale: Pick<Scale, 'x' | 'y'>,
  sizeToWeightMultiplier: number | string,
): number => {
  return (
    ((width * Number(scale.x) * height * Number(scale.y)) / 10_000) * Number(sizeToWeightMultiplier)
  )
}
