/** @type {import('next').NextConfig} */
const nextConfig = {
  // Infisical SDK 使用 NAPI-RS 原生二进制（.node 文件），webpack 无法打包，
  // 需在服务端作为 external 交给 Node 运行时加载，否则 API route 编译时报 Module parse failed（500）
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.externals.push('@infisical/sdk');
    }
    return config;
  },

  // 配置跨域，允许 Vue 前端（localhost:3000）调用 API
  async headers() {
    return [
      {
        source: '/api/:path*',
        headers: [
          { key: 'Access-Control-Allow-Credentials', value: 'true' },
          { key: 'Access-Control-Allow-Origin', value: 'http://localhost:3000' },
          { key: 'Access-Control-Allow-Methods', value: 'GET,POST,PUT,DELETE,OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type, Authorization' },
        ],
      },
    ];
  },
};

export default nextConfig;
