// Development and tests only: lets the reading child run from the TypeScript sources with Node's own type stripping,
// which needs no compiler process (the child may start none). The sources import each other as `./name.js`, as the
// compiled code does; this maps such an import from a `.ts` file to the `.ts` file beside it. The compiled API
// (dist/, the image) starts dist/file-reading/child-main.js and never loads this file.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.endsWith('.ts')) {
      try {
        return nextResolve(`${specifier.slice(0, -'.js'.length)}.ts`, context);
      } catch {
        // No .ts file of that name: resolve the specifier as written.
      }
    }
    return nextResolve(specifier, context);
  },
});
