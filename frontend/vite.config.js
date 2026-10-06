import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const API_HOST = env.VITE_ADMIN_API_HOST || 'localhost';
  const API_PORT = env.VITE_ADMIN_API_PORT || '8090';
  const API_BASE_URL = env.VITE_API_BASE_URL || '/v1';

  return {
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      port: 8080,
      proxy: {
        [API_BASE_URL]: {
          target: `http://${API_HOST}:${API_PORT}`,
          changeOrigin: true,
          secure: false,
          rewrite: (path) => path.replace(new RegExp(`^${API_BASE_URL}`), ''),
        },
      },
    },
    preview: {
      host: '0.0.0.0',
      port: 8080,
      proxy: {
        [API_BASE_URL]: {
          target: `http://${API_HOST}:${API_PORT}`,
          changeOrigin: true,
          secure: false,
          rewrite: (path) => path.replace(new RegExp(`^${API_BASE_URL}`), ''),
        },
      },
    },
  };
});
