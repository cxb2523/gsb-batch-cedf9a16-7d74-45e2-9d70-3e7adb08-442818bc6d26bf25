/**
 * Decodes image sources (e.g. the base64 data urls produced by
 * {@link import('../model/Assets').Assets}) and resolves with their real
 * intrinsic pixel dimensions.
 *
 * The scene load chain awaits this for every sprite so that the real width
 * and height are known (and written into the sprite meta) *before* a scene
 * is marked as loaded.
 */
export interface ImageDimensions {
  width: number
  height: number
}

export type ImageDecoder = (src: string) => Promise<ImageDimensions>

/**
 * Decode a single image using the DOM `Image` element.
 *
 * Rejects when the image cannot be decoded or reports no usable dimensions,
 * so that a broken sprite aborts the whole scene load instead of silently
 * falling back to the 100x100 default meta size.
 */
export const decodeImageDimensions: ImageDecoder = (src) =>
  new Promise<ImageDimensions>((resolve, reject) => {
    const image = new Image()

    image.addEventListener(
      'load',
      () => {
        const width = image.naturalWidth || image.width
        const height = image.naturalHeight || image.height

        if (!width || !height) {
          reject(new Error('Image decoded but did not report any dimensions'))
          return
        }

        resolve({ width, height })
      },
      { once: true },
    )

    image.addEventListener(
      'error',
      () => {
        reject(new Error('Failed to decode sprite image'))
      },
      { once: true },
    )

    image.src = src
  })

/**
 * Decode all sources concurrently. The returned promise resolves when every
 * source has decoded; it rejects as soon as any image fails to decode.
 */
export const decodeAllImageDimensions = async (
  sources: readonly string[],
  decode: ImageDecoder = decodeImageDimensions,
): Promise<ImageDimensions[]> => Promise.all(sources.map((src) => decode(src)))
