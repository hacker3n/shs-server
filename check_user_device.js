const { Pool } = require('pg');
const pool = new Pool({
  connectionString: 'postgresql://neondb_owner:npg_e2sG9CHcNzMA@ep-aged-dust-banl2zss-pooler.c-8.eu-central-1.aws.neon.tech/neondb?sslmode=require',
  ssl: { rejectUnauthorized: false }
});

async function main() {
  const d = await pool.query("SELECT * FROM devices WHERE device_id = 'bf70e269877fe120'");
  console.log("DEVICE:", d.rows);
  const s = await pool.query("SELECT * FROM subscriptions WHERE device_id = 'bf70e269877fe120'");
  console.log("SUB:", s.rows);
  process.exit(0);
}
main();
