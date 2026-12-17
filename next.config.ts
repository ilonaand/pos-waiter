import type { NextConfig } from 'next';
const config: NextConfig = {
  // The designer compiler runs on the server and uses native Node dependencies.
  serverExternalPackages: ['@tailwindcss/node', '@tailwindcss/oxide'],
};
export default config;
