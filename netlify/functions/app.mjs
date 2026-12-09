// Runs the whole site as one Netlify function; static files in /public are served by the CDN first.
// The app itself is pre-bundled into dist/server.mjs by `npm run build` (build.mjs).
import handler from '../../dist/server.mjs';

export default handler;

export const config = {
  path: '/*',
  preferStatic: true,
};
