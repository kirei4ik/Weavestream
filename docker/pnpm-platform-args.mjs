#!/usr/bin/env node
/**
 * Prints pnpm's per-command platform flags for Docker install stages.
 *
 * The root pnpm-workspace.yaml `supportedArchitectures`
 * (linux/darwin/win32 × x64/arm64 × musl/glibc) is deliberately
 * cross-platform so one lockfile serves every developer machine. Inside a
 * Docker build that list makes pnpm hydrate every platform's prebuilt
 * optional binaries — @next/swc-darwin-x64, @img/sharp-win32-* and friends —
 * into the image's node_modules (ws-2fh: the darwin swc tarball even burst
 * Coolify's build disk). pnpm's per-command --os/--cpu/--libc options
 * *replace* the matching arrays for the one command they are passed to
 * (pnpm 11.9.0, config/reader/lib/overrideSupportedArchitecturesWithCLI),
 * so a Docker-only install narrows to the target platform while local
 * development keeps the workspace defaults untouched. A key that is left
 * out keeps the workspace's multi-platform list for that axis, so all
 * install stages of an image (deps and the production prune) must pass
 * the same flags.
 *
 * Values come from the running Node — nothing is hardcoded, so the same
 * Dockerfile builds x64 and arm64. The libc probe mirrors pnpm's own
 * vendored detect-libc v2: glibc via the process report header, musl via
 * ld-musl/libc.musl shared objects. On an undetected linux the --libc
 * flag is omitted, which keeps the workspace's [musl, glibc] list — that
 * costs some image size but never hides a needed binary.
 *
 * Usage (Dockerfile RUN):
 *   pnpm install --frozen-lockfile ... $(node pnpm-platform-args.mjs)
 * Self-test (hermetic, no network):
 *   node docker/pnpm-platform-args.mjs --self-test
 */

const SHELL_SAFE_FLAGS = /^--os=[a-z0-9]+ --cpu=[a-z0-9]+( --libc=(glibc|musl))?$/
const LIBC_FAMILIES = new Set(['glibc', 'musl'])

/**
 * Detected libc family of the running Node, or undefined. Mirrors pnpm's
 * vendored detect-libc v2: newer Node reports glibc via
 * `header.glibcVersionRuntime` (older Node used `header.glibcVersion`),
 * and musl-linked builds expose an ld-musl/libc.musl shared object.
 */
function detectLibc() {
  const report = process.report?.getReport?.()
  if (!report) return undefined
  if (report.header?.glibcVersionRuntime || report.header?.glibcVersion) {
    return 'glibc'
  }
  if (
    Array.isArray(report.sharedObjects) &&
    report.sharedObjects.some((f) => f.includes('libc.musl-') || f.includes('ld-musl-'))
  ) {
    return 'musl'
  }
  return undefined
}

/**
 * The pnpm install flag string for one target platform. `libc` is only
 * meaningful on linux; elsewhere it is ignored.
 */
export function pnpmPlatformFlags(platform = process.platform, arch = process.arch, libc = detectLibc()) {
  const flags = [`--os=${platform}`, `--cpu=${arch}`]
  if (platform === 'linux' && LIBC_FAMILIES.has(libc)) {
    flags.push(`--libc=${libc}`)
  }
  return flags.join(' ')
}

function fail(message) {
  console.error(`pnpm-platform-args self-test FAILED: ${message}`)
  process.exit(1)
}

function expectEqual(actual, expected, label) {
  if (actual !== expected) fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function selfTest() {
  expectEqual(pnpmPlatformFlags('linux', 'x64', 'musl'), '--os=linux --cpu=x64 --libc=musl', 'linux x64 musl')
  expectEqual(pnpmPlatformFlags('linux', 'arm64', 'musl'), '--os=linux --cpu=arm64 --libc=musl', 'linux arm64 musl')
  expectEqual(pnpmPlatformFlags('linux', 'x64', 'glibc'), '--os=linux --cpu=x64 --libc=glibc', 'linux x64 glibc')
  expectEqual(pnpmPlatformFlags('darwin', 'arm64', undefined), '--os=darwin --cpu=arm64', 'libc ignored off linux')
  expectEqual(pnpmPlatformFlags('linux', 'x64', null), '--os=linux --cpu=x64', 'undetected libc omitted')

  // The Dockerfiles consume this via unquoted $(...) word splitting, so
  // the output must stay one line of plain shell-safe tokens.
  const current = pnpmPlatformFlags()
  if (!SHELL_SAFE_FLAGS.test(current)) fail(`unsafe output shape: ${JSON.stringify(current)}`)
  if (!current.startsWith(`--os=${process.platform} --cpu=${process.arch}`)) {
    fail(`current platform mismatch: ${current}`)
  }
  if (process.platform === 'linux' && !current.includes('--libc=')) {
    fail(`linux must detect a libc family or omit the flag by design: ${current}`)
  }

  console.error('pnpm-platform-args self-test OK')
}

if (process.argv[2] === '--self-test') {
  selfTest()
} else {
  process.stdout.write(`${pnpmPlatformFlags()}\n`)
}
