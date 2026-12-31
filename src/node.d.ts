// The little of Node the worker uses. Orca's worker typings do not include Node's.
declare module 'node:crypto' {
  export function createHash(algorithm: 'sha1'): { update(data: string): { digest(encoding: 'hex'): string } }
}
declare const process: { ppid: number }
