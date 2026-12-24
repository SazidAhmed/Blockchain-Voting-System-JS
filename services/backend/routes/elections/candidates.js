const express = require('express');
const router = express.Router();
const { validationResult } = require('express-validator');
const { pool } = require('../../config/db');
const { auth, adminAuth } = require('../../middleware/auth');
const { candidateRules } = require('../../middleware/validation');
const AdminAuditLogger = require('../../utils/adminAuditLogger');
const { getClientIp } = require('./clientIp');

const adminLogger = new AdminAuditLogger(pool);

const MAX_CANDIDATES = 50;

const isEditable = (election) => !election.is_locked && election.status === 'pending';

// Runs work() while holding the election row, so an activation cannot slip in
// between the pending/unlocked check and the write. The connection is released
// before this returns: the audit loggers need their own.
async function withElectionLocked(electionId, work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[election]] = await connection.query(
      'SELECT status, is_locked FROM elections WHERE id = ? FOR UPDATE',
      [electionId]
    );
    const outcome = await work(connection, election);
    await connection.commit();
    return outcome;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

// @route   POST /api/elections/:id/candidates
// @desc    Add candidate to election (before election starts)
// @access  Admin only
router.post('/:id/candidates', auth, adminAuth, candidateRules, async (req, res) => {
  try {
    const { name, description } = req.body;
    const electionId = req.params.id;
    const adminId = req.user.id;
    const clientIp = getClientIp(req);

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      const [{ msg }] = errors.array();
      await adminLogger.logFailedAction(
        adminId, 'ADD_CANDIDATE', 'candidates', null,
        msg,
        { electionId, ipAddress: clientIp }
      );
      return res.status(400).json({ message: msg });
    }

    const { election, candidateId, full } = await withElectionLocked(electionId, async (connection, election) => {
      if (!election || !isEditable(election)) return { election };

      const [[{ total }]] = await connection.query(
        'SELECT COUNT(*) AS total FROM candidates WHERE election_id = ?',
        [electionId]
      );
      if (Number(total) >= MAX_CANDIDATES) return { election, full: true };

      const [result] = await connection.query(
        'INSERT INTO candidates (election_id, name, description, is_locked) VALUES (?, ?, ?, ?)',
        [electionId, name, description || null, false]
      );
      return { election, candidateId: result.insertId };
    });

    if (!election) {
      return res.status(404).json({ message: 'Election not found' });
    }

    // Check if election is locked
    if (!isEditable(election)) {
      await adminLogger.logFailedAction(
        adminId, 'ADD_CANDIDATE', 'candidates', null,
        'Candidates can only be added while the election is pending and not locked',
        { electionId, status: election.status, isLocked: election.is_locked, ipAddress: clientIp }
      );
      
      await adminLogger.logSecurityEvent(
        adminId, 'UNAUTHORIZED_MUTATION_ATTEMPT', 'HIGH',
        `Attempt to add candidate to locked or started election #${electionId}`,
        { electionId, status: election.status }
      );

      return res.status(403).json({ 
        message: 'Candidates can only be added while the election is pending and not locked' 
      });
    }

    if (full) {
      const message = `Maximum ${MAX_CANDIDATES} candidates allowed`;
      await adminLogger.logFailedAction(
        adminId, 'ADD_CANDIDATE', 'candidates', null,
        message,
        { electionId, ipAddress: clientIp }
      );
      return res.status(400).json({ message });
    }

    // Log the action
    await adminLogger.logAdminAction(
      adminId, 'ADD_CANDIDATE', 'candidates', candidateId,
      { electionId, name, description },
      { ipAddress: clientIp, userAgent: req.get('user-agent') }
    );

    res.status(201).json({
      message: 'Candidate added successfully',
      candidateId,
      name,
      description
    });
  } catch (err) {
    console.error(err);
    await adminLogger.logFailedAction(
      req.user.id, 'ADD_CANDIDATE', 'candidates', null,
      err.message,
      { electionId: req.params.id, ipAddress: getClientIp(req) }
    );
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   DELETE /api/candidates/:id
// @desc    Delete a candidate (before election starts)
// @access  Admin only
router.delete('/:electionId/candidates/:candidateId', auth, adminAuth, async (req, res) => {
  try {
    const { electionId, candidateId } = req.params;
    const adminId = req.user.id;
    const clientIp = getClientIp(req);

    const { election, candidate } = await withElectionLocked(electionId, async (connection, election) => {
      const [[candidate]] = await connection.query(
        'SELECT id, name FROM candidates WHERE id = ? AND election_id = ?',
        [candidateId, electionId]
      );
      if (candidate && election && isEditable(election)) {
        await connection.query('DELETE FROM candidates WHERE id = ?', [candidateId]);
      }
      return { election, candidate };
    });

    if (!candidate) {
      return res.status(404).json({ message: 'Candidate not found' });
    }
    if (!election) {
      return res.status(404).json({ message: 'Election not found' });
    }

    // Check if election is locked
    if (!isEditable(election)) {
      await adminLogger.logFailedAction(
        adminId, 'DELETE_CANDIDATE', 'candidates', candidateId,
        'Candidates can only be deleted while the election is pending and not locked',
        { electionId, status: election.status, isLocked: election.is_locked, ipAddress: clientIp }
      );

      await adminLogger.logSecurityEvent(
        adminId, 'UNAUTHORIZED_MUTATION_ATTEMPT', 'HIGH',
        `Attempt to delete candidate from locked or started election #${electionId}`,
        { electionId, candidateId, status: election.status }
      );

      return res.status(403).json({ 
        message: 'Candidates can only be deleted while the election is pending and not locked' 
      });
    }

    // Log the action
    await adminLogger.logAdminAction(
      adminId, 'DELETE_CANDIDATE', 'candidates', candidateId,
      { electionId, candidateName: candidate.name },
      { ipAddress: clientIp, userAgent: req.get('user-agent') }
    );

    res.json({ message: 'Candidate deleted successfully' });
  } catch (err) {
    console.error(err);
    await adminLogger.logFailedAction(
      req.user.id, 'DELETE_CANDIDATE', 'candidates', req.params.candidateId,
      err.message,
      { electionId: req.params.electionId, ipAddress: getClientIp(req) }
    );
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
