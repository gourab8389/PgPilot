# Owner role and the ALTER ROLE guard

Each project's SQL runs as a no-login owner role (`<role>_o`). The login role switches into it
automatically, and on both tiers `ALTER ROLE ... PASSWORD` is refused with SQLSTATE 42501.

## Known limit

Postgres lets a session alter its own session user. A user who deliberately runs `SET ROLE NONE`
returns to the login role and can then change that role's password. The server cannot block this.

## Safety net

The reconciler (every minute, at most every 5 minutes per project) asks the agent to open a
connection with the stored password (through the agent, not the pooler). If authentication fails
(SQLSTATE 28P01 or 28000) it sets a `Drift detected:` status message, records the audit action
`project.password_mismatch`, and the project page offers **Fix password** (the existing rotate
flow). The note clears itself when the password works again. Nothing is deleted or changed.
