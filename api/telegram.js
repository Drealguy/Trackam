// Vercel builds dist/ before it runs this.
import { run } from '../dist/vercel.js';

export default { fetch: (request) => run('telegram', request) };
