import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: Number(process.env.WEB_PORT ?? 3000),
    strictPort: true,
    // M11 PR4 · 允许 cloudflare tunnel 域名(quick tunnel = *.trycloudflare.com / named tunnel = *.cfargotunnel.com)
    // vite 5 默认只放行 localhost · 不开会被 'Blocked request' 拒
    allowedHosts: ['localhost', '127.0.0.1', '.trycloudflare.com', '.cfargotunnel.com'],
    proxy: {
      '/api': {
        target: process.env.API_URL ?? 'http://localhost:3001',
        changeOrigin: true,
        // 透传 cloudflare 加的 X-Forwarded-* header 到 :3001(让 fastify trustProxy 看到真实公网域名)
        // 不能用 xfwd:true · 它会把 X-Forwarded-Proto 设为 vite 自己看到的 'http' 覆盖 cloudflared 的 'https'
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const xfProto = req.headers['x-forwarded-proto'];
            const xfHost = req.headers['x-forwarded-host'] ?? req.headers['host'];
            if (typeof xfProto === 'string') proxyReq.setHeader('x-forwarded-proto', xfProto);
            if (typeof xfHost === 'string') proxyReq.setHeader('x-forwarded-host', xfHost);
          });
        },
      },
    },
  },
});
