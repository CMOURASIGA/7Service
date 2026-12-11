-- SOMENTE LABORATORIO / BANCO LOCAL DESCARTAVEL. Nao aplicar em Supabase operacional.
BEGIN;
CREATE SCHEMA IF NOT EXISTS cfiscal_avulsa_lab;
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.orders(
 id text PRIMARY KEY, customer_id text NOT NULL, email text NOT NULL, cnpj char(14) NOT NULL
 CHECK(cnpj ~ '^[0-9]{14}$'), amount_cents integer NOT NULL DEFAULT 1500 CHECK(amount_cents=1500),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','paid')),
 txid text UNIQUE, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS avulsa_one_pending_per_customer_cnpj
 ON cfiscal_avulsa_lab.orders(customer_id,cnpj) WHERE state='pending';
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.credits(
 credit_id text PRIMARY KEY, order_id text NOT NULL UNIQUE REFERENCES cfiscal_avulsa_lab.orders(id),
 source text NOT NULL CHECK(source IN ('psp_sandbox','bank_statement_sandbox')),
 statement_id text, confirmed_at timestamptz NOT NULL, UNIQUE(source,credit_id));
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.rights(
 customer_id text NOT NULL,cnpj char(14) NOT NULL CHECK(cnpj ~ '^[0-9]{14}$'),
 order_id text NOT NULL UNIQUE REFERENCES cfiscal_avulsa_lab.orders(id),
 credit_id text NOT NULL UNIQUE REFERENCES cfiscal_avulsa_lab.credits(credit_id),
 PRIMARY KEY(customer_id,cnpj));
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.receipts(
 order_id text NOT NULL REFERENCES cfiscal_avulsa_lab.orders(id),sha256 char(64) NOT NULL,
 parsed_txid text,parsed_amount_cents integer,PRIMARY KEY(order_id,sha256));
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.reports(
 id text PRIMARY KEY,customer_id text NOT NULL,cnpj char(14) NOT NULL,
 competence char(7) NOT NULL CHECK(competence ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 summary text NOT NULL, limitations text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(customer_id,cnpj) REFERENCES cfiscal_avulsa_lab.rights(customer_id,cnpj));
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.invites(
 customer_id text NOT NULL,email text NOT NULL,token_hash char(64) NOT NULL UNIQUE,
 expires_at timestamptz NOT NULL,used_at timestamptz,PRIMARY KEY(customer_id,email));
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.outbox(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,customer_id text NOT NULL,email text NOT NULL,
 kind text NOT NULL CHECK(kind='invitation'),token_hash char(64) NOT NULL,
 created_at timestamptz DEFAULT now(),delivered_at timestamptz);
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.customer_accounts(
 customer_id text PRIMARY KEY, email text NOT NULL UNIQUE, account_id text NOT NULL UNIQUE,
 salt char(32) NOT NULL CHECK(length(salt)=32),
 password_hash char(64) NOT NULL CHECK(length(password_hash)=64),
 role text NOT NULL DEFAULT 'customer' CHECK(role='customer'),
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.access_customer_links(
  auth_user_id text PRIMARY KEY,
  customer_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Somente extrato sintético inserido pelo operador local autorizado. Sem dados bancários.
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.statement_credits(
 credit_id text PRIMARY KEY,
 statement_id text NOT NULL,
 order_id text NOT NULL REFERENCES cfiscal_avulsa_lab.orders(id),
 txid text NOT NULL,
 amount_cents integer NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','settled')),
 credited_at timestamptz,
 operator_id text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 CHECK((status='settled' AND credited_at IS NOT NULL) OR
       (status='pending' AND credited_at IS NULL))
);
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.statement_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event text NOT NULL,
 order_id text,
 credit_id text,
 operator_id text NOT NULL,
 reason text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cfiscal_avulsa_lab.audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,event text NOT NULL,customer_id text,
 order_id text,reference text,created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON SCHEMA cfiscal_avulsa_lab FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA cfiscal_avulsa_lab FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cfiscal_avulsa_lab FROM PUBLIC;
COMMIT;
