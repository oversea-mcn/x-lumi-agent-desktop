/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 本地开发鉴权:构建期设 1 才出现开发身份表单(见 src/lib/api.ts)。线上不设。 */
  readonly VITE_LUMI_DEV_AUTH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
