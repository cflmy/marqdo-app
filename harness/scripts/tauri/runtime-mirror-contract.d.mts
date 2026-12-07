export declare const GITEE_MAX_ATTACHMENT_BYTES: number
export declare const GITHUB_RELEASE_PREFIX: string
export declare const GITEE_RELEASE_PREFIX: string
export declare const S3_RELEASE_PREFIX: string
export declare const TRUSTED_RUNTIME_PREFIXES: ReadonlyArray<string>
export declare const RUNTIME_MIRROR_INVENTORY_SCHEMA: string
export declare const RUNTIME_MIRROR_INVENTORY_SCHEMA_VERSION: number
export declare const RUNTIME_SOURCES: ReadonlyArray<'github' | 's3' | 'gitee'>

export type RuntimeMirrorSource = 'github' | 's3' | 'gitee'

export interface RuntimeMirrorLayerAsset {
  readonly role: 'app' | 'node'
  readonly name: string
  readonly bytes: number
  readonly sha256: string
  readonly urls: { readonly github: string; readonly s3: string; readonly gitee: string | null }
  readonly expectedSources: ReadonlyArray<RuntimeMirrorSource>
}

export interface RuntimeMirrorInventory {
  readonly schema: string
  readonly schema_version: number
  readonly tag: string
  readonly target: string
  readonly version: string
  readonly nodeVersion: string
  readonly assets: ReadonlyArray<RuntimeMirrorLayerAsset>
}

export interface LayeredRuntimeDescriptor {
  readonly schemaVersion: 2
  readonly tag: string
  readonly target: string
  readonly url: string
  readonly mirrors: ReadonlyArray<string>
  readonly sha256: string
  readonly bytes: number
  readonly node: {
    readonly version: string
    readonly url: string
    readonly mirrors: ReadonlyArray<string>
    readonly sha256: string
    readonly bytes: number
  }
}

export declare function releaseTag(version: string): string
export declare function archiveExtension(filePath: string): string
export declare function layerArchiveName(options: {
  role: 'app' | 'node'
  version?: string
  nodeVersion?: string
  target: string
  sha256: string
  extension?: string
}): string
export declare function layerUrls(options: { tag: string; name: string; bytes: number }): {
  github: string
  s3: string
  gitee: string | null
}
export declare function isTrustedRuntimeUrl(url: string): boolean
export declare function runtimeSource(url: string): RuntimeMirrorSource | 'untrusted'
export declare function assetFilename(url: string): string
export declare function tagFromUrl(url: string): string
export declare function buildLayerAsset(options: {
  role: 'app' | 'node'
  tag: string
  version?: string
  nodeVersion?: string
  target: string
  name: string
  bytes: number
  sha256: string
}): RuntimeMirrorLayerAsset
export declare function buildRuntimeMirrorInventory(options: {
  tag: string
  target: string
  app: { version: string; name: string; bytes: number; sha256: string }
  node: { version: string; name: string; bytes: number; sha256: string }
}): RuntimeMirrorInventory
export declare function buildLayeredDescriptor(inventory: RuntimeMirrorInventory): LayeredRuntimeDescriptor
export declare function validateRuntimeMirrorInventory(inventory: RuntimeMirrorInventory): RuntimeMirrorInventory
export declare function validateRuntimeDescriptor(options: {
  descriptor: LayeredRuntimeDescriptor
  inventory: RuntimeMirrorInventory
}): LayeredRuntimeDescriptor
