import { REGEX_FILE_EXTENSION } from '../constants'

/**
 * Capitalise the first character of a string.
 *
 * Kept as a plain function instead of relying on the
 * `String.prototype.capitaliseFirstLetter` side-effect installed by
 * `src/init.ts`, so asset creation (and the scene load chain) works in any
 * runtime or test without first importing the application bootstrap.
 */
const capitaliseFirstLetter = (value: string): string =>
  value.charAt(0).toUpperCase() + value.slice(1)

export class SpriteAsset {
  public id: string = ''
  public name: string = ''
  public relativePath: string = ''
  public src: string = ''

  static create(relativePath: string, src: string): SpriteAsset {
    const name = capitaliseFirstLetter(
      relativePath
        .substring(relativePath.lastIndexOf('/') + 1)
        .replace(REGEX_FILE_EXTENSION, '')
        .replace(/[-_]/g, ' '),
    )

    return {
      id: relativePath, // Easy-mode identifier that doesn't require persistence between sessions
      name,
      relativePath,
      src,
    }
  }
}
