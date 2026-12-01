import { defineConfig } from 'vitest/config';

/** Live tests call paid external APIs with the key in .env. Run explicitly. */
export default defineConfig({
  test: {
    include: ['src/**/*.live.ts'],
    environment: 'node',
    fileParallelism: false,
  },
});
