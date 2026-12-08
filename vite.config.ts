import { devvit } from '@devvit/start/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Bundles are written in ASCII only (non-ASCII characters become \u escapes).
 * An uploaded server bundle once arrived on Reddit with one Korean character of the item catalog replaced by
 * U+FFFD (three bytes of a multi-byte character were decoded apart), which changed the economy benchmark edition
 * and failed every purchase. Which character broke depended on the byte layout of that build. With no multi-byte
 * characters in the file there is nothing to split.
 */
const ascii = { build: { rollupOptions: { output: { charset: 'ascii' as const } } } };

/** Reddit build (client + server). Only `vite build` is supported by the Devvit plugin. */
export default defineConfig({
  plugins: [react(), devvit({ client: ascii, server: ascii })],
  // An explicit private test build can exercise a real provider job once per receipt.
  // LANDS_FRESH_ISLAND="<token>|<name>" makes one upload start the private test community over on a new island post.
  define: { __LANDS_STUDIO_CHECK__: JSON.stringify(process.env.LANDS_STUDIO_CHECK ?? ''), __LANDS_FRESH_ISLAND__: JSON.stringify(process.env.LANDS_FRESH_ISLAND ?? '') },
});
