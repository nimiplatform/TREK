import path from 'node:path';
import { fileURLToPath } from 'node:url';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import touchHover from './postcss/touchHover.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default {
  // touchHover last: it guards the :hover rules Tailwind has just written too.
  plugins: [
    tailwindcss({ config: path.resolve(__dirname, 'tailwind.config.js') }),
    autoprefixer(),
    touchHover(),
  ],
};
