export async function resolve(specifier, context, nextResolve) {
  if (
    (specifier.startsWith('./') || specifier.startsWith('../')) &&
    !/\.(js|mjs|cjs|json)$/.test(specifier)
  ) {
    try {
      return await nextResolve(`${specifier}.js`, context);
    } catch {
      /* fall through */
    }
  }
  return nextResolve(specifier, context);
}
