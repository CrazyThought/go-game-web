// @ts-check
// apps/server 独立 ESLint flat config（替代原 next lint / eslint-config-next）
// 仅覆盖 TS 源码，检查口径与根目录 eslint.config.mjs 中的 TS 规则保持一致
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  // 构建产物与依赖不参与检查
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      // 与仓库约定一致：强制 import type，避免运行时导入
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  // 关闭与 Prettier 冲突的格式类规则（必须置于数组末尾）
  eslintConfigPrettier,
);
