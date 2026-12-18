/** @type {import('next').NextConfig} */
const nextConfig = {
  /* config options here */
  reactCompiler: true,
  devIndicators: false,
  // The authentication middleware (src/middleware.js) runs in the Edge runtime,
  // where process.env is not populated from .env.local automatically. Mapping
  // JWT_SECRET here makes it available to middleware without exposing it to the
  // browser (env values are server-side only).
  env: {
    JWT_SECRET: process.env.JWT_SECRET,
  },
};

export default nextConfig;
