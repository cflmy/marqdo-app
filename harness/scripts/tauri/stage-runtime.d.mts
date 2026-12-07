export declare const BANNED_PACKAGES: Set<string>
export declare function isBannedPackageName(name: string): boolean
export declare function targetToPlatformArch(target: string): { platform: string; arch: string }
export declare function shouldExcludePackageEntry(
  pkgName: string,
  relPath: string,
  isDir: boolean,
  target: { platform: string; arch: string },
  manifest: Record<string, unknown>,
  isMarqdoPkg: boolean,
): string | undefined
export declare function verifyStagedRuntimeTree(
  appDir: string,
  options?: {
    nodeBinary?: string
    target?: { platform: string; arch: string }
  },
): void
