// Local server. On Netlify the same app runs as a function (netlify/functions/app.mjs).
const app = require('./src/app');
const { ready } = require('./src/db');

const PORT = process.env.PORT || 3000;
ready().then(() => {
  app.listen(PORT, () => {
    console.log(`Assessment site running at http://localhost:${PORT}`);
    console.log(`  Candidates: http://localhost:${PORT}/`);
    console.log(`  Admin:      http://localhost:${PORT}/admin`);
  });
});
