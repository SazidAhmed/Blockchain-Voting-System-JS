const app = require('./app');
const { initDatabase } = require('./config/database');

const PORT = process.env.PORT || 4000;

// Refuse to start with a missing or placeholder API key (the .env.example value is public)
function validateEnv() {
  const key = process.env.INSTITUTION_API_KEY || '';
  if (!key || /change[-_]?me/i.test(key) || key.length < 16) {
    console.error('FATAL: INSTITUTION_API_KEY is missing, too short (<16), or a placeholder.');
    console.error('Run `bash infra/scripts/generate-secrets.sh .env` to generate secrets.');
    process.exit(1);
  }
}

async function start() {
  validateEnv();
  for (let attempt = 1; attempt <= 15; attempt++) {
    try { await initDatabase(); break; }
    catch (err) {
      console.log('Attempt ' + attempt + '/15 - DB not ready: ' + err.message);
      if (attempt === 15) { process.exit(1); }
      await new Promise(r => setTimeout(r, 3000));
    }
  }
  // No host: listens on IPv4 and IPv6. The health check's "localhost" is IPv6 first.
  app.listen(PORT, () => console.log('Institution API on port ' + PORT));
}

start();
