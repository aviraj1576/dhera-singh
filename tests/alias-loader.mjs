// Lets Node's test runner load the app's TypeScript: "@/x" → "src/x.ts", and extensionless
// relative imports inside src/ get ".ts".
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
  }
  if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.includes("/src/")) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
}
