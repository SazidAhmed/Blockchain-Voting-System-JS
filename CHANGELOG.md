# Changelog

All notable changes to this project are recorded here.

## Unreleased

### Added

- Voters can vote from a new device. When a browser has no voting keys, the
  vote page creates a new signing key and registers it with
  `PUT /api/users/me/signing-key`, after the account password and a code sent
  by email (`POST /api/users/me/signing-key/code`).

### Fixed

- Voter app: after a page reload the vote page now asks for the password to
  unlock the voting keys, instead of failing and asking the voter to log in
  again. The key lookup uses the institution ID.
