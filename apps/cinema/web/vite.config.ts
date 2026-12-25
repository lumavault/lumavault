import { liveNas } from '@lumavault/ui/vite'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The build script runs a second build in this mode, which adds the Chromecast receiver page to
// the app's output folder.
const RECEIVER_MODE = 'receiver'

export default defineConfig(({ mode }) => {
  if (mode === RECEIVER_MODE) {
    return {
      build: {
        // A TV's built-in browser can be years behind the browsers the app supports, so the
        // receiver is built with older syntax. Building it apart leaves the app's own files
        // exactly as they were.
        target: 'es2017',
        emptyOutDir: false,
        copyPublicDir: false,
        rollupOptions: { input: 'receiver.html' },
      },
    }
  }
  return {
    plugins: [
      tanstackRouter({ target: 'react', autoCodeSplitting: true }),
      react(),
      tailwindcss(),
      liveNas('cinema'),
    ],
    server: {
      port: 3002,
      strictPort: true,
    },
  }
})
