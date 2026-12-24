-- =====================================================
-- University Blockchain Voting System - Initial Schema
-- Migration: 001 (Consolidated)
-- Description: Complete database schema for the voting system
-- Date: 2026-08-02
-- 
-- TABLE OF CONTENTS:
-- 1. Core Tables (Users, Elections, Candidates)
-- 2. Voting Tables (Voter Registrations, Votes)
-- 3. Audit Tables (Audit Logs, Admin Audit/Security Logs)
-- 4. System Tables (OTP, Token Blacklist, Migrations)
-- 5. Views (Active Elections, Admin Activity)
--
-- Tables and columns that no code used were removed (see migration 003,
-- which removes them from existing databases).
-- =====================================================

SET NAMES utf8mb4;
SET CHARACTER SET utf8mb4;

-- =====================================================
-- SECTION 1: CORE TABLES
-- =====================================================

-- =====================================================
-- USERS TABLE
-- Stores voter/admin accounts with encrypted profile data
-- Key fields: institution_id, public_key
-- =====================================================
CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    institution_id VARCHAR(50) UNIQUE NOT NULL COMMENT 'Unique university ID',
    username VARCHAR(100) NOT NULL,
    password VARCHAR(60) NOT NULL COMMENT 'Bcrypt hashed password (60 chars)',
    role ENUM('student', 'teacher', 'staff', 'board_member', 'admin') NOT NULL,
    email VARCHAR(120) UNIQUE NOT NULL,
    public_key TEXT COMMENT 'User public key for signing votes',
    
    encrypted_profile_blob TEXT COMMENT 'Encrypted PII data',
    
    registration_status ENUM('pending', 'verified', 'active', 'suspended') DEFAULT 'pending',
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    last_login TIMESTAMP NULL,
    -- Epoch milliseconds of the last password change or reset; sessions issued
    -- before it are refused (existing databases get this from migration 006)
    password_changed_at BIGINT NULL,
    
    INDEX idx_registration_status (registration_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Registered voters and administrators';

-- =====================================================
-- ELECTIONS TABLE
-- Election configurations with threshold encryption keys
-- Key fields: status, public_key, tally_key, threshold_params
-- =====================================================
CREATE TABLE IF NOT EXISTS elections (
    id INT AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    
    start_date DATETIME NOT NULL,
    end_date DATETIME NOT NULL,
    
    status ENUM('pending', 'active', 'completed', 'cancelled', 'tallying') DEFAULT 'pending',
    
    public_key TEXT NOT NULL COMMENT 'Threshold encryption public key (ElGamal)',
    tally_key TEXT NULL COMMENT 'AES key for encrypted tally (RSA PEM ~1700 chars)',
    threshold_params JSON COMMENT 'Threshold parameters (t, n, shares)',
    
    results_released BOOLEAN DEFAULT FALSE,
    results_released_at TIMESTAMP NULL,
    
    eligible_roles JSON COMMENT 'Array of roles allowed to vote',
    
    created_by INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    
    tally_completed_at TIMESTAMP NULL,
    results_hash VARCHAR(64) COMMENT 'SHA256 hash of final tally',
    
    is_locked BOOLEAN DEFAULT FALSE,
    locked_at TIMESTAMP NULL,
    locked_by INT NULL,
    
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (locked_by) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_status (status),
    INDEX idx_dates (start_date, end_date),
    INDEX idx_created_by (created_by),
    INDEX idx_locked_by (locked_by),
    INDEX idx_auto_release (status, results_released, end_date) COMMENT 'Composite index for auto-release scheduler'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Election configurations';

-- =====================================================
-- CANDIDATES TABLE
-- Candidate information for each election
-- Key fields: election_id, name, display_order
-- =====================================================
CREATE TABLE IF NOT EXISTS candidates (
    id INT AUTO_INCREMENT PRIMARY KEY,
    election_id INT NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    metadata JSON COMMENT 'Additional candidate information',
    
    display_order INT DEFAULT 0,
    
    is_locked BOOLEAN DEFAULT FALSE,
    locked_at TIMESTAMP NULL,
    locked_by INT NULL,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    
    FOREIGN KEY (election_id) REFERENCES elections(id) ON DELETE CASCADE,
    FOREIGN KEY (locked_by) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_election_id (election_id),
    INDEX idx_election_name (election_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Election candidates';


-- =====================================================
-- SECTION 2: VOTING TABLES
-- =====================================================

-- =====================================================
-- VOTER_REGISTRATIONS TABLE
-- Tracks voter registration and voting status
-- Key fields: user_id, election_id, status (registered/voted)
-- =====================================================
CREATE TABLE IF NOT EXISTS voter_registrations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    election_id INT NOT NULL,
    
    registration_token VARCHAR(255) UNIQUE,
    
    status ENUM('registered', 'voted', 'revoked') DEFAULT 'registered',
    
    registered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    voted_at TIMESTAMP NULL,
    
    UNIQUE KEY unique_user_election (user_id, election_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (election_id) REFERENCES elections(id) ON DELETE CASCADE,
    INDEX idx_election_id (election_id),
    INDEX idx_status (status),
    INDEX idx_election_status (election_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Voter registration tracking';

-- =====================================================
-- VOTES_META TABLE
-- Vote metadata with blockchain references and nullifiers
-- Key fields: tx_hash, nullifier_hash, encrypted_ballot, signature
-- =====================================================
CREATE TABLE IF NOT EXISTS votes_meta (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    
    tx_hash VARCHAR(64) UNIQUE NOT NULL COMMENT 'Transaction hash from blockchain',
    block_index INT NOT NULL COMMENT 'Block number where vote was included',
    
    election_id INT NOT NULL,
    
    nullifier_hash VARCHAR(64) UNIQUE NOT NULL COMMENT 'SHA256 of nullifier',
    
    cipher_ref TEXT COMMENT 'Reference to encrypted ballot (on-chain or off-chain)',
    encrypted_ballot TEXT COMMENT 'Encrypted ballot data (threshold encrypted)',
    
    signature TEXT COMMENT 'ECDSA signature of the vote package',
    voter_public_key TEXT COMMENT 'Public key used for signature verification (unlinkable to user)',
    
    merkle_root VARCHAR(64) COMMENT 'Merkle root of block',
    merkle_proof JSON COMMENT 'Merkle inclusion proof',
    
    timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (election_id) REFERENCES elections(id) ON DELETE RESTRICT,
    INDEX idx_election_id (election_id),
    INDEX idx_block_index (block_index),
    INDEX idx_timestamp (timestamp),
    INDEX idx_signature (signature(64)),
    INDEX idx_election_block (election_id, block_index)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Vote metadata and nullifiers';

-- =====================================================
-- SECTION 3: AUDIT TABLES
-- =====================================================

-- =====================================================
-- AUDIT_LOGS TABLE
-- Tamper-evident audit trail for all system events
-- Key fields: event_type, user_id, log_hash, previous_hash
-- =====================================================
CREATE TABLE IF NOT EXISTS audit_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    
    event_type VARCHAR(50) NOT NULL COMMENT 'e.g., USER_REGISTERED, VOTE_CAST, NODE_ADDED',
    event_category ENUM('auth', 'vote', 'election', 'node', 'admin', 'security') NOT NULL,
    
    user_id INT COMMENT 'User who performed the action (if applicable)',
    ip_address VARCHAR(45) COMMENT 'IPv4 or IPv6 address',
    user_agent TEXT COMMENT 'Browser/client information',
    
    target_type VARCHAR(50) COMMENT 'e.g., election, vote, node',
    target_id VARCHAR(64) COMMENT 'ID of the affected resource',
    
    details JSON COMMENT 'Additional event details',
    
    severity ENUM('info', 'warning', 'error', 'critical') DEFAULT 'info',
    
    previous_hash VARCHAR(72) COMMENT 'Hash of previous log entry',
    log_hash VARCHAR(72) COMMENT 'v2:<HMAC-SHA256 hex> of this entry and previous_hash',
    
    timestamp TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),
    
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_event_type (event_type),
    INDEX idx_event_category (event_category),
    INDEX idx_user_id (user_id),
    INDEX idx_timestamp (timestamp),
    INDEX idx_severity (severity),
    INDEX idx_log_hash (log_hash),
    INDEX idx_event_type_timestamp (event_type, timestamp)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Tamper-evident audit trail';

-- =====================================================
-- ADMIN_AUDIT_LOGS TABLE
-- Admin action audit trail with change tracking
-- Key fields: admin_id, action_type, resource_type, change_hash
-- =====================================================
CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    admin_id INT NOT NULL,
    action_type VARCHAR(50) NOT NULL,
    resource_type VARCHAR(50) NOT NULL,
    resource_id INT,
    changes MEDIUMTEXT,
    change_hash VARCHAR(72) COMMENT 'v2:<HMAC-SHA256 hex> of the whole row',
    previous_hash VARCHAR(72) NULL COMMENT 'change_hash of the row before this one (NULL on rows written before the link)',
    action_signature VARCHAR(64),
    reason VARCHAR(500),
    ip_address VARCHAR(45),
    user_agent TEXT,
    metadata JSON,
    timestamp DATETIME(3) NOT NULL,
    status ENUM('success', 'failed') DEFAULT 'success',
    verified BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_admin_id (admin_id),
    INDEX idx_action_type (action_type),
    INDEX idx_resource_type (resource_type),
    INDEX idx_timestamp (timestamp),
    INDEX idx_admin_timestamp (admin_id, timestamp),
    FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Admin audit log entries';

-- =====================================================
-- ADMIN_SECURITY_LOGS TABLE
-- Security event logging for admin actions
-- Key fields: admin_id, event_type, severity, acknowledged
-- =====================================================
CREATE TABLE IF NOT EXISTS admin_security_logs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    admin_id INT NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    severity ENUM('LOW', 'MEDIUM', 'HIGH', 'CRITICAL') DEFAULT 'MEDIUM',
    description VARCHAR(500),
    metadata JSON,
    timestamp DATETIME NOT NULL,
    acknowledged BOOLEAN DEFAULT FALSE,
    acknowledged_by INT,
    acknowledged_at DATETIME,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_admin_id (admin_id),
    INDEX idx_event_type (event_type),
    INDEX idx_severity (severity),
    INDEX idx_timestamp (timestamp),
    INDEX idx_acknowledged_by (acknowledged_by),
    FOREIGN KEY (admin_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Admin security log entries';

-- =====================================================
-- SECTION 4: SYSTEM TABLES
-- =====================================================

-- =====================================================
-- OTP_CODES TABLE
-- One-time passwords for voter registration
-- Key fields: institution_id, code, email, expires_at
-- =====================================================
CREATE TABLE IF NOT EXISTS otp_codes (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    -- institution ID, or RESET:<ID> for a password reset code (migration 006)
    institution_id VARCHAR(64) UNIQUE NOT NULL,
    code VARCHAR(10) NOT NULL,
    email VARCHAR(255) NOT NULL,
    expires_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    attempts INT DEFAULT 0,
    verified BOOLEAN DEFAULT FALSE,
    verified_at BIGINT NULL,
    -- SHA-256 of the single-use registration token issued by /verify-otp
    -- (existing databases get this column from migration 002)
    verification_token_hash CHAR(64) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='OTP codes for voter registration';

-- =====================================================
-- TOKEN_BLACKLIST TABLE
-- Revoked JWT tokens (logout/invalidation)
-- Key fields: jti (JWT ID), expires_at
-- =====================================================
CREATE TABLE IF NOT EXISTS token_blacklist (
    jti VARCHAR(255) PRIMARY KEY,
    expires_at BIGINT NOT NULL,
    INDEX idx_expires_at (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Revoked JWT tokens';

-- =====================================================
-- SECTION 5: VIEWS
-- =====================================================

-- =====================================================
-- v_active_elections VIEW
-- Active/pending elections with counts
-- =====================================================
CREATE OR REPLACE VIEW v_active_elections AS
SELECT
    e.id,
    e.title,
    e.description,
    e.start_date,
    e.end_date,
    e.status,
    COUNT(DISTINCT c.id) as candidate_count,
    COUNT(DISTINCT vr.id) as registered_voters,
    COUNT(DISTINCT vm.id) as votes_cast
FROM elections e
LEFT JOIN candidates c ON e.id = c.election_id
LEFT JOIN voter_registrations vr ON e.id = vr.election_id AND vr.status = 'registered'
LEFT JOIN votes_meta vm ON e.id = vm.election_id
WHERE e.status IN ('pending', 'active')
GROUP BY e.id;

-- =====================================================
-- admin_activity_summary VIEW
-- Admin action statistics and last activity
-- =====================================================
CREATE OR REPLACE VIEW admin_activity_summary AS
SELECT
    u.id,
    u.username,
    u.email,
    COUNT(CASE WHEN aal.action_type = 'CREATE_ELECTION' THEN 1 END) as elections_created,
    COUNT(CASE WHEN aal.action_type = 'ADD_CANDIDATE' THEN 1 END) as candidates_added,
    COUNT(CASE WHEN aal.action_type = 'DELETE_CANDIDATE' THEN 1 END) as candidates_deleted,
    COUNT(CASE WHEN aal.action_type = 'ACTIVATE_ELECTION' THEN 1 END) as elections_activated,
    COUNT(CASE WHEN aal.action_type = 'DEACTIVATE_ELECTION' THEN 1 END) as elections_deactivated,
    COUNT(CASE WHEN aal.status = 'failed' THEN 1 END) as failed_actions,
    MAX(aal.timestamp) as last_action
FROM users u
LEFT JOIN admin_audit_logs aal ON u.id = aal.admin_id
WHERE u.role = 'admin'
GROUP BY u.id, u.username, u.email;

-- =====================================================
-- SCHEMA_MIGRATIONS TABLE
-- Migration version tracking with checksums
-- =====================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    migration_name VARCHAR(255) UNIQUE NOT NULL,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    checksum VARCHAR(64) COMMENT 'SHA256 of migration file'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO schema_migrations (migration_name, checksum) VALUES
    ('001_initial_schema', SHA2('001_initial_schema.sql', 256));

-- =====================================================
-- END OF MIGRATION 001
-- =====================================================
