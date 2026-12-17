-- Disposable lab only. Mirrors the relevant subset of Supabase's official
-- self-hosted roles.sql, executed by the image during first initialization.
\set pgpass `echo "$POSTGRES_PASSWORD"`
ALTER USER authenticator WITH PASSWORD :'pgpass';
ALTER USER supabase_auth_admin WITH PASSWORD :'pgpass';
