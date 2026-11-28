import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    include: ['tests/*.spec.{ts,tsx}'],
    env: {
      MONGODB_URI: 'mongodb://127.0.0.1:27017/junction_unused',
      JWT_SECRET: 'unit-test-secret-not-for-deployment',
      WEB_ORIGINS: 'http://localhost:5173',
    },
  },
});
