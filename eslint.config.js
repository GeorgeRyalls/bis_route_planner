import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'aidlc/**', '.claude/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      // SD4: text from Wowhead or the pasted JSON is placed as text, never as page code.
      'no-restricted-properties': [
        'error',
        {
          property: 'innerHTML',
          message: 'Use textContent. Text from outside must never be placed as page code (SD4).',
        },
        {
          property: 'outerHTML',
          message: 'Use textContent (SD4).',
        },
        {
          property: 'insertAdjacentHTML',
          message: 'Use textContent (SD4).',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression[left.property.name='innerHTML']",
          message: 'innerHTML is forbidden (SD4).',
        },
      ],
    },
  },
);
