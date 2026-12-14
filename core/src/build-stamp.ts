/**
 * Which build of Spine is running: the version in package.json and the commit it was built from (docs/verify-build.md). The device registers
 * the web build's own (`web/src/build-info.ts`); a process that registered none (the tests) has none. An export names the build that made it
 * (`archive/manifest.ts`, `made_by`), so a file that will not restore can be traced to the build that wrote it.
 */
export interface BuildStamp {
  version: string;
  commit: string;
}

let current: BuildStamp | null = null;

export const useBuildStamp = (stamp: BuildStamp | null): void => { current = stamp; };

/** The build registered, or null. */
export const buildStamp = (): BuildStamp | null => current;
