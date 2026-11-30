import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['tests/**/*.test.js'],
        environment: 'node',
        // The English texts of locales/ui.csv in place before every test (tests/setup/i18n.js).
        setupFiles: ['tests/setup/i18n.js'],
    },
});
