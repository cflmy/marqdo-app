import type { RuntimeMirrorInventory, RuntimeMirrorLayerAsset, RuntimeMirrorSource } from './runtime-mirror-contract.mjs'

export declare const RUNTIME_MIRROR_READINESS_SCHEMA: string
export declare const RUNTIME_MIRROR_READINESS_SCHEMA_VERSION: number
export declare const DEFAULT_TIMEOUT_MS: number

export type RuntimeMirrorFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface RuntimeMirrorSourceRecord {
  readonly source: RuntimeMirrorSource
  readonly url: string
  readonly status: 'verified' | 'missing' | 'mismatch' | 'error'
  readonly kind: string
  readonly httpStatus: number | null
  readonly bytes: number | null
  readonly sha256: string | null
  readonly message: string | null
  readonly durationMs: number
}

export interface RuntimeMirrorReleaseAssetRecord {
  readonly role: 'app' | 'node'
  readonly name: string
  readonly status: 'verified' | 'missing' | 'mismatch'
  readonly kind: string
  readonly bytes: number | null
  readonly sha256: string | null
}

export interface RuntimeMirrorReleaseCheck {
  readonly tag: string
  readonly status: 'verified' | 'not-ready'
  readonly assets: ReadonlyArray<RuntimeMirrorReleaseAssetRecord>
}

export interface RuntimeMirrorReadinessReport {
  readonly schema: string
  readonly schema_version: number
  readonly generated_at: string
  readonly tag: string
  readonly target: string
  readonly status: 'ready' | 'not-ready'
  readonly requestedSources: ReadonlyArray<RuntimeMirrorSource>
  readonly assets: ReadonlyArray<{
    readonly role: 'app' | 'node'
    readonly name: string
    readonly bytes: number
    readonly sha256: string
    readonly expected: ReadonlyArray<RuntimeMirrorSource>
    readonly ready: boolean
    readonly sources: ReadonlyArray<RuntimeMirrorSourceRecord>
  }>
  readonly sources: Record<RuntimeMirrorSource, {
    readonly expected: number
    readonly verified: number
    readonly missing: number
    readonly mismatch: number
    readonly error: number
  }>
  readonly release: RuntimeMirrorReleaseCheck | null
}

export declare function classifyHttpStatus(status: number): string
export declare function classifyFetchFailure(error: unknown): string
export declare function verifyRuntimeSource(
  candidate: { source: RuntimeMirrorSource; url: string; expected: RuntimeMirrorLayerAsset },
  options?: { fetchImpl?: RuntimeMirrorFetch; timeoutMs?: number },
): Promise<RuntimeMirrorSourceRecord>
export declare function verifyReleaseAssets(
  inventory: RuntimeMirrorInventory,
  release: {
    tag_name?: string
    assets?: ReadonlyArray<{ name: string; size: number; digest?: string }>
  },
): RuntimeMirrorReleaseCheck
export declare function verifyRuntimeMirrors(
  inventory: RuntimeMirrorInventory,
  options?: {
    fetchImpl?: RuntimeMirrorFetch
    sources?: ReadonlyArray<RuntimeMirrorSource>
    timeoutMs?: number
    release?: {
      tag_name?: string
      assets?: ReadonlyArray<{ name: string; size: number; digest?: string }>
    } | null
  },
): Promise<RuntimeMirrorReadinessReport>
