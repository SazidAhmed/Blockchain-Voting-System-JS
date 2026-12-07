# Changelog

All notable changes to this project are recorded here.

## Unreleased

### Fixed

- Voter app: after a page reload the vote page now asks for the password to
  unlock the voting keys, instead of failing and asking the voter to log in
  again. The key lookup uses the institution ID.
