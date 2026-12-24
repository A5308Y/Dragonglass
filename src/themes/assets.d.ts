/** Files a theme brings along. esbuild puts them into `main.js`, the only script a vault receives. */
declare module "*.css" {
  const text: string;
  export default text;
}
declare module "*.mp3" {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
declare module "*.webp" {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
declare module "*.woff2" {
  const bytes: Uint8Array<ArrayBuffer>;
  export default bytes;
}
