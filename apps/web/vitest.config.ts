import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // ARQ-5: los tests del paquete compartido (validación, demos, setlists) también corren en CI.
    include: ['src/**/*.test.ts', '../../packages/bands-domain/src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
})
