// The optional host build replaces this module with two files embedded in the Bun executable.
type Asset = { readonly path: string; readonly sha256: string }
export type TailnetAssets = { readonly addon: Asset; readonly library: Asset }
const assets: TailnetAssets | undefined = undefined
export default assets
