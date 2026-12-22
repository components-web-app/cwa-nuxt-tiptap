import { createConfigForNuxt } from '@nuxt/eslint-config/flat'

const flatConfigComposer = createConfigForNuxt({ features: { stylistic: true } })

flatConfigComposer.prepend({ ignores: ['.claude/**', 'coverage/**', 'dist/**', 'playground/.output/**', 'test/e2e/app/.output/**', 'test/e2e/app/.nuxt/**', 'test/e2e/app/*.mjs', 'test/e2e/results/**'] })

flatConfigComposer.override('nuxt/vue/rules', {
  rules: {
    'vue/multi-word-component-names': 'off',
    'vue/no-multiple-template-root': 'off',
  },
})

flatConfigComposer.override('nuxt/typescript/rules', {
  rules: {
    '@typescript-eslint/no-unused-vars': ['error', {
      argsIgnorePattern: '^_',
      ignoreRestSiblings: true,
      varsIgnorePattern: '^_',
      caughtErrors: 'none',
    }],
    '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
    '@typescript-eslint/ban-ts-comment': 'off',
    '@typescript-eslint/no-dynamic-delete': 'off',
    '@typescript-eslint/no-explicit-any': 'off',
  },
})

export default flatConfigComposer
