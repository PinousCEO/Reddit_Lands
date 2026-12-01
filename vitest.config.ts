import { defineConfig } from 'vitest/config';

/** Unit tests cover the pure TypeScript core (src/shared) and server services. */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
