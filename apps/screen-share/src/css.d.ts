/**
 * Side-effect CSS imports are an esbuild feature — it extracts them into
 * `main.css`, which the host then inlines. TypeScript needs to be told the
 * module exists.
 */
declare module "*.css";
