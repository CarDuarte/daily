import react from '@vitejs/plugin-react';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react()],
  // "npm run build" makes two things: the app in dist/ and, as an "SSR build", server/generated/.
  build: { outDir: 'dist', emptyOutDir: true, copyPublicDir: !isSsrBuild },
  // .claude/worktrees can hold other copies of this project, and data/ changes with every save.
  server: { watch: { ignored: ['**/.claude/**', '**/data/**'] } },
  // The storage tests write many files, which can take a while on a busy computer.
  test: { exclude: [...configDefaults.exclude, '**/.claude/**'], testTimeout: 20_000 },
}));
