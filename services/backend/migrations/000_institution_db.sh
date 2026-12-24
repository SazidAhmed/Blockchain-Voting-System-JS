#!/bin/bash
# Run by the MySQL image on the first start of an empty data volume (this
# folder is mounted as /docker-entrypoint-initdb.d). Keep this file executable:
# Docker Desktop on macOS reports every mounted file as executable, so the image
# tries to run it and a non-executable file stops the first start. It also works
# when the image sources it instead.
#
# Creates the institutional directory database for institution-api and lets
# the application user read and write it, so that service never needs the
# MySQL root password. Needs INSTITUTION_DB_NAME on the mysql service.
#
# A data volume that already exists is not touched. To add the database to
# one by hand, run the statements below as root with the names filled in.

set -e

: "${INSTITUTION_DB_NAME:?INSTITUTION_DB_NAME must be set on the mysql service}"
: "${MYSQL_USER:?MYSQL_USER must be set on the mysql service}"

case "${INSTITUTION_DB_NAME}${MYSQL_USER}" in
  *[!A-Za-z0-9_]*)
    echo "INSTITUTION_DB_NAME and MYSQL_USER may only contain letters, digits and _" >&2
    exit 1
    ;;
esac

MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --protocol=socket -uroot <<SQL
CREATE DATABASE IF NOT EXISTS \`${INSTITUTION_DB_NAME}\`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS \`${INSTITUTION_DB_NAME}\`.institution_members (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  institution_id VARCHAR(20)  UNIQUE NOT NULL,
  full_name      VARCHAR(100) NOT NULL,
  email          VARCHAR(120) UNIQUE NOT NULL,
  role           ENUM('student','teacher','staff') NOT NULL,
  department     VARCHAR(100) NOT NULL,
  year_level     VARCHAR(20)  NULL,
  is_voter       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_institution_id (institution_id),
  INDEX idx_voter_role_id (is_voter, role, institution_id),
  FULLTEXT INDEX ft_members_name (full_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

GRANT SELECT, INSERT, UPDATE, DELETE ON \`${INSTITUTION_DB_NAME}\`.* TO '${MYSQL_USER}'@'%';
SQL
