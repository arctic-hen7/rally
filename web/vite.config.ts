import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
    clearScreen: false,
    plugins: [react(), tailwindcss()],
    server: {
        host: '127.0.0.1',
        strictPort: true,
        proxy: {
            '^/(api|auth|events|git|health|hooks|internal)(?:[/?]|$)': `http://${process.env.RALLY_BIND || '127.0.0.1:8788'}`,
        },
    },
});
