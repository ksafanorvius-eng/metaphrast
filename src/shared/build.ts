/** Номер сборки, подставляется esbuild (build.mjs). В тестах — 'dev'. */
declare const __BUILD_ID__: string | undefined;

export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';
