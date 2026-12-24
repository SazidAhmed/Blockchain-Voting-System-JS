/**
 * Database Seed Script
 * Creates sample data for development and testing
 * 
 * WARNING: Only run this in development environments!
 */

const mysql = require('mysql2/promise');
const { hashPassword } = require('../utils/password');
const crypto = require('crypto');
require('dotenv').config();

class DatabaseSeeder {
  constructor() {
    this.connection = null;
    this.createdIds = {
      users: []
    };
  }

  async connect() {
    this.connection = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      port: process.env.DB_PORT || 3306,
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'voting_db'
    });
    console.log('✓ Connected to database');
  }

  async disconnect() {
    if (this.connection) {
      await this.connection.end();
      console.log('✓ Disconnected from database');
    }
  }

  async clearExistingData() {
    console.log('\n→ Clearing existing seed data...');
    
    const tables = [
      'votes_meta',
      'audit_logs',
      'users'
    ];

    for (const table of tables) {
      await this.connection.query(`DELETE FROM ${table} WHERE 1=1`);
    }
    
    console.log('  ✓ Cleared existing data');
  }

  async seedUsers() {
    console.log('\n→ Seeding users...');

    const users = [
      {
        institution_id: 'ADMIN001',
        username: 'Admin User',
        password: await hashPassword(this.adminPassword),
        role: 'admin',
        email: 'admin@university.edu',
        registration_status: 'verified'
      }
    ];

    for (const user of users) {
      const publicKey = crypto.randomBytes(32).toString('hex');

      const [result] = await this.connection.query(
        `INSERT INTO users 
         (institution_id, username, password, role, email, public_key, registration_status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [user.institution_id, user.username, user.password, user.role, user.email,
         publicKey, user.registration_status]
      );

      this.createdIds.users.push(result.insertId);
      console.log(`  ✓ Created user: ${user.username} (${user.role})`);
    }
  }

  async seed() {
    console.log('========================================');
    console.log('Database Seeder - Development Data');
    console.log('========================================\n');

    console.log('⚠️  WARNING: This will delete existing data!\n');

    // Never wipe a production database
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to seed: NODE_ENV=production. The seeder deletes users, votes and audit logs.');
    }

    // Admin password: explicit SEED_ADMIN_PASSWORD (test stack), otherwise a
    // random one shown once. A fixed default (admin123) was a known credential.
    this.adminPassword = process.env.SEED_ADMIN_PASSWORD || require('crypto').randomBytes(12).toString('base64url');

    try {
      await this.connect();
      const [[{ votes }]] = await this.connection.query('SELECT COUNT(*) AS votes FROM votes_meta');
      if (Number(votes) > 0 && !process.argv.includes('--force')) {
        throw new Error(`Refusing to seed: ${votes} recorded vote(s) would be deleted. Re-run with --force if this is really a disposable database.`);
      }
      await this.clearExistingData();
      await this.seedUsers();

      console.log('\n========================================');
      console.log('Seeding Summary');
      console.log('========================================');
      console.log(`Users created: ${this.createdIds.users.length}`);
      console.log('\n  ℹ️  Elections and candidates are not seeded - create them via the admin panel.');
      console.log('\n✓ Database seeding completed successfully!');
      console.log('\n📝 Login Credentials (Development Only):');
      console.log(`  Admin:    ADMIN001 / ${process.env.SEED_ADMIN_PASSWORD ? '(SEED_ADMIN_PASSWORD)' : this.adminPassword}`);
      if (!process.env.SEED_ADMIN_PASSWORD) console.log('  This password is shown only once. Change it after first login (admin panel: Change password).\n');

    } catch (error) {
      console.error('\n✗ Seeding failed:', error.message);
      console.error(error.stack);
      throw error;
    } finally {
      await this.disconnect();
    }
  }
}

// Run seeder if called directly
if (require.main === module) {
  const seeder = new DatabaseSeeder();
  seeder.seed().catch(error => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
}

module.exports = DatabaseSeeder;
