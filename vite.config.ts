import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";

const repositoryName = process.env.GITHUB_REPOSITORY?.split("/")[1];
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://api.github.com",
  "worker-src 'self'",
  "form-action 'self'",
].join("; ");

const productionSecurityPolicy: Plugin = {
  name: "production-content-security-policy",
  apply: "build",
  transformIndexHtml(html) {
    return html.replace(
      /<head>/i,
      (head) =>
        `${head}\n    <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy}" />`,
    );
  },
};

export default defineConfig({
  base:
    process.env.GITHUB_ACTIONS === "true" && repositoryName
      ? `/${repositoryName}/`
      : "/",
  plugins: [vue(), productionSecurityPolicy],
});
