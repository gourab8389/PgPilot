// A developer's local .env may enable the development-only real SMTP override; tests never do.
process.env.ALLOW_REAL_SMTP = '0';
